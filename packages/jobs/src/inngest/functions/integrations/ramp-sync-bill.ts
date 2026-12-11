// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { posting } from "@carbon/api/postings.server";
import { purchaseInvoiceStatus } from "@carbon/database/lifecycle";
import {
  findPaymentRequests,
  PAYMENT_REQUEST_ID_PREFIX,
  type PaymentRequestRow
} from "@carbon/database/payment-requests";
import { round } from "@carbon/database/precision";
import {
  codeSelections,
  type RampBill,
  type RampClient,
  resolveRampSupplier
} from "@carbon/ee/ramp.server";
import { storage } from "@carbon/files";
import { getLogger } from "@carbon/logger";
import { stripSpecialCharacters } from "@carbon/utils/string";
import { parseDate } from "@internationalized/date";
import {
  isPostedRampBill,
  type RampBillLine,
  stageOrResumeRampBill
} from "./ramp-sync-bill-stage";
import { recordRampFamilyError } from "./ramp-sync-observability";
import {
  finishedRampBillPayment,
  groupRampBillsByPayment,
  loadRampBillPaymentPageState,
  type RampBillPaymentDependencies,
  type RampCardPaymentAccount,
  type RampPaidBill,
  rampBillPaymentRoute,
  syncRampBatchPayment,
  syncRampBillPayment,
  syncRampRequestPayment
} from "./ramp-sync-payment";
import {
  isRampEntityInScope,
  isRampInboundFamilyEnabled
} from "./ramp-sync-policy";
import {
  confirmRampSyncs,
  documentTypeForFile,
  type FailItem,
  type FamilyResult,
  getRampCurrencyDecimals,
  getRampExchangeRate,
  invoiceDeepLinkUrl,
  normalizeVerifiedMinorAmount,
  purchaseOrderDeepLinkUrl,
  type RampSyncContext,
  recordRampFamilyFailure,
  recordRampSyncFailures,
  resolveRampFamilyFailure,
  resolveRampSyncOperations,
  type SyncItem,
  verifyCostCenters,
  verifyProjects
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

/** Ramp bill status that means the bill has been fully paid. */
const BILL_PAID_STATUS = "PAID";

type BuiltInvoiceLine = RampBillLine;

/**
 * GET /bills exposes vendor.id/name; retain legacy business_name compatibility.
 */
function extractRampVendor(bill: RampBill): { id?: string; name: string } {
  const vendor = bill.vendor as
    | {
        id?: string;
        name?: string;
        business_name?: string;
      }
    | null
    | undefined;
  const name =
    vendor?.name ??
    vendor?.business_name ??
    ((bill as { vendor_name?: string }).vendor_name || "");
  return { id: vendor?.id, name };
}

/**
 * Build G/L-coded invoice lines from a Ramp bill's line items. Returns an error
 * message when a line is uncoded or the coded account doesn't exist — the caller
 * creates nothing in that case.
 */
async function buildBillLines(
  ctx: RampSyncContext,
  bill: RampBill,
  currencyCode: string
): Promise<{ lines: BuiltInvoiceLine[] } | { error: string }> {
  const uncoded =
    "Bill line is coded to an account Carbon doesn't recognize — recode the bill in Ramp";
  if (!ctx.companyGroupId)
    return { error: "Cannot verify bill accounts without a company group" };

  const items = [
    ...(bill.line_items ?? []),
    ...((Array.isArray(bill.inventory_line_items)
      ? bill.inventory_line_items
      : []) as NonNullable<RampBill["line_items"]>)
  ];
  if (items.length === 0) {
    return { error: "Bill has no line items to post" };
  }

  const lines: BuiltInvoiceLine[] = [];
  for (const item of items) {
    const { accountId, costCenterId, projectId } = codeSelections(
      item.accounting_field_selections
    );
    if (!accountId) return { error: uncoded };
    const normalized = await normalizeVerifiedMinorAmount(
      ctx,
      item.amount,
      currencyCode,
      "Bill line amount"
    );
    if (!normalized.ok) return { error: normalized.error };
    lines.push({
      accountId,
      costCenterId,
      projectId,
      amount: normalized.value,
      ...(typeof item.purchase_order_line_item_id === "string"
        ? { purchaseOrderLineId: item.purchase_order_line_item_id }
        : {}),
      ...(typeof item.quantity === "number" ? { quantity: item.quantity } : {}),
      description: item.memo ?? null
    });
  }

  // `account` (chart of accounts) is scoped by companyGroupId, NOT companyId —
  // it has no companyId column, so filtering by it errored and made every coded
  // bill fail "Failed to verify accounts". Mirror the charge builder:
  // scope to the group (the ids are Carbon's pushed account.id, so group-scoping
  // is both correct and tenant-safe).
  const accountIds = [...new Set(lines.map((line) => line.accountId))];
  let accountQuery = ctx.client
    .from("account")
    .select("id")
    .in("id", accountIds);
  if (ctx.companyGroupId) {
    accountQuery = accountQuery.eq("companyGroupId", ctx.companyGroupId);
  }
  const { data: accounts, error } = await accountQuery;
  if (error) {
    return { error: `Failed to verify accounts: ${error.message}` };
  }
  const known = new Set((accounts ?? []).map((row) => row.id));
  if (accountIds.some((id) => !known.has(id))) {
    return { error: uncoded };
  }

  const costCenterError = await verifyCostCenters(ctx, lines);
  if (costCenterError) return { error: costCenterError };

  const projectError = await verifyProjects(ctx, lines);
  if (projectError) return { error: projectError };

  return { lines };
}

/**
 * The day a Ramp bill belongs to: the accounting date its user set in Ramp,
 * else the supplier's invoice date. Null leaves the post on today's date.
 *
 * A value that is not a calendar date is passed over. The posting refuses one
 * before its body runs, which leaves the claimed invoice Pending for good.
 */
export function rampBillPostingDate(
  bill: Pick<RampBill, "accounting_date" | "issued_at">
): string | null {
  for (const value of [bill.accounting_date, bill.issued_at]) {
    const day = value?.slice(0, 10);
    if (!day) continue;
    try {
      return parseDate(day).toString();
    } catch {
      // Not YYYY-MM-DD: try the next date.
    }
  }
  return null;
}

/** A dated post that did not go through, as `postRampInvoiceOn` observed it. */
type FailedRampPost = {
  fail: string;
  /** The invoice's status read back after the post. */
  status?: string;
  postError?: string;
  /** The post answered with a refusal (a 4xx), not a failure. */
  refused?: boolean;
};

/**
 * Whether a dated post that did not go through is tried again on today's
 * date: only when the post refused it and returned the invoice to Draft. A
 * failure (a lost connection, a deadlock) says nothing about the date, so the
 * bill keeps its own date for the next run.
 */
export function postsTodayInstead(
  dated: Pick<FailedRampPost, "status" | "refused">
): boolean {
  return dated.status === "Draft" && dated.refused === true;
}

/**
 * Claim only a Draft, then observe the stored outcome. The posting server
 * function owns rollback; an ambiguous response must never re-draft a posted
 * invoice or start a second invocation while the first is still Pending.
 *
 * With a `postingDate` the invoice posts on that day. When the post refuses
 * the date (a locked or closed period, a date before the cutover, a line that
 * keeps today's date) it has returned the invoice to Draft, and the invoice
 * posts today instead; `datedToday` carries the reason. A post that failed is
 * not tried on today's date (`postsTodayInstead`).
 */
export async function postRampInvoice(
  ctx: RampSyncContext,
  invoiceRowId: string,
  postingDate?: string | null
): Promise<{ readableId: string; datedToday?: string } | { fail: string }> {
  const dated = await postRampInvoiceOn(ctx, invoiceRowId, postingDate);
  if (!postingDate || !("fail" in dated) || !postsTodayInstead(dated)) {
    return dated;
  }
  const today = await postRampInvoiceOn(ctx, invoiceRowId, null);
  return "fail" in today
    ? today
    : { ...today, datedToday: dated.postError ?? dated.fail };
}

async function postRampInvoiceOn(
  ctx: RampSyncContext,
  invoiceRowId: string,
  postingDate: string | null | undefined
): Promise<{ readableId: string } | FailedRampPost> {
  const info = await ctx.client
    .from("purchaseInvoice")
    .select("invoiceId, status")
    .eq("id", invoiceRowId)
    .eq("companyId", ctx.companyId)
    .single();
  if (info.error || !info.data) {
    return {
      fail: `Failed to read invoice: ${info.error?.message ?? "missing"}`
    };
  }
  const readableId = info.data.invoiceId;
  if (info.data.status === "Pending" || info.data.status === "Voided") {
    return {
      fail: `Invoice ${readableId} is ${info.data.status}, not ready to post`
    };
  }
  if (isPostedRampBill(info.data.status)) return { readableId };
  if (info.data.status !== "Draft")
    return { fail: `Invoice ${readableId} is not a posted bill` };

  const pending = await ctx.client
    .from("purchaseInvoice")
    .update({ status: "Pending" })
    .eq("id", invoiceRowId)
    .eq("companyId", ctx.companyId)
    .in("status", purchaseInvoiceStatus.from("Pending", ["Draft"]))
    .select("id")
    .maybeSingle();
  if (pending.error || !pending.data) {
    return {
      fail: `Failed to claim Draft invoice: ${pending.error?.message ?? "invoice is no longer Draft"}`
    };
  }

  let postError: string | undefined;
  let refused = false;
  try {
    const posted = await posting(
      "post-purchase-invoice",
      {
        client: ctx.client,
        db: ctx.db,
        companyId: ctx.companyId,
        userId: "system"
      },
      {
        invoiceId: invoiceRowId,
        ...(postingDate ? { postingDate } : {})
      }
    );
    postError = posted.error?.message;
    refused =
      posted.error !== null &&
      posted.error.status >= 400 &&
      posted.error.status < 500;
  } catch (error) {
    postError = error instanceof Error ? error.message : String(error);
  }
  const observed = await ctx.client
    .from("purchaseInvoice")
    .select("status")
    .eq("id", invoiceRowId)
    .eq("companyId", ctx.companyId)
    .maybeSingle();
  const outcome = observedPost(readableId, observed, postError);
  return "fail" in outcome
    ? { ...outcome, status: observed.data?.status, postError, refused }
    : outcome;
}

/** What a post came to, by the invoice read back after it: a lost response can
 *  still have posted, and a clean one need not have. */
export function observedPost(
  readableId: string,
  observed: {
    data: { status: Parameters<typeof isPostedRampBill>[0] } | null;
    error: { message: string } | null;
  },
  postError: string | undefined
): { readableId: string } | { fail: string } {
  if (
    observed.error ||
    !observed.data ||
    !isPostedRampBill(observed.data.status)
  ) {
    return {
      fail: `Invoice ${readableId} is ${observed.data?.status ?? "unobservable"}, not posted${postError ? `: ${postError}` : observed.error ? `: ${observed.error.message}` : ""}`
    };
  }
  return { readableId };
}

/**
 * Attach a bill's `invoice_urls` PDFs to the invoice's private bucket + document
 * rows. Non-fatal by contract — any failure is logged and skipped.
 */
async function attachBillDocuments(
  ctx: RampSyncContext,
  args: { invoiceRowId: string; urls: string[] }
): Promise<void> {
  if (args.urls.length === 0) return;
  const companyGroups = ctx.companyGroupId ? [ctx.companyGroupId] : [];

  let index = 0;
  for (const url of args.urls) {
    index += 1;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        logger.error("Ramp bill document download failed", {
          companyId: ctx.companyId,
          status: response.status
        });
        continue;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const basename =
        url.split("?")[0]?.split("/").pop() || `bill-${index}.pdf`;
      const name = stripSpecialCharacters(basename);
      const path = `${ctx.companyId}/purchase-invoice/${args.invoiceRowId}/${name}`;

      const uploaded = await storage(ctx.client)
        .company(ctx.companyId)
        .upload(path, bytes, { upsert: true });
      if (uploaded.error) {
        logger.error("Ramp bill document upload failed", {
          companyId: ctx.companyId,
          error: uploaded.error
        });
        continue;
      }

      const inserted = await ctx.client.from("document").insert({
        path,
        name,
        size: bytes.byteLength,
        type: documentTypeForFile(name),
        sourceDocumentId: args.invoiceRowId,
        companyId: ctx.companyId,
        createdBy: "system",
        readGroups: companyGroups,
        writeGroups: companyGroups
      });
      if (inserted.error) {
        logger.error("Ramp bill document insert failed", {
          companyId: ctx.companyId,
          error: inserted.error
        });
      }
    } catch (documentError) {
      logger.error("Ramp bill document attach threw", {
        companyId: ctx.companyId,
        error: documentError
      });
    }
  }
}

/**
 * The payment requests a page of Ramp bills was made from, by `remote_id`, in
 * one query. A page is at most Ramp's page size, so the id list is bounded.
 */
function findBillPaymentRequests(ctx: RampSyncContext, bills: RampBill[]) {
  const ids = bills.flatMap((bill) =>
    bill.remote_id?.startsWith(PAYMENT_REQUEST_ID_PREFIX)
      ? [bill.remote_id]
      : []
  );
  return findPaymentRequests(ctx.db, ctx.companyId, ids);
}

/** A synced bill, with why it posted today when its own date was refused. */
type DatedSyncItem = SyncItem & { datedToday?: string };

/** Sync Activity entity of a bill that posted today, not on its own date. */
export const RAMP_BILL_DATE_ENTITY = "billPostingDate";

/**
 * Sync one Ramp bill into Carbon as a posted purchase invoice. Returns `ok` when
 * a new invoice was created + posted, `skip` when an existing invoice was linked
 * (Carbon-born / duplicate — nothing created), or `fail`.
 */
async function syncBill(
  ctx: RampSyncContext,
  ramp: RampClient,
  bill: RampBill,
  request: PaymentRequestRow | undefined
): Promise<
  { ok: DatedSyncItem } | { skip: DatedSyncItem } | { fail: FailItem }
> {
  try {
    const vendorCredits = bill.applied_vendor_credits;
    if (Array.isArray(vendorCredits) && vendorCredits.length > 0) {
      throw new Error(
        "Bill applies vendor credits, which Carbon does not sync. Add payment requests in Carbon instead."
      );
    }
    // A bill Carbon made from a payment request: its invoice (or order)
    // already holds the amount. Confirm it and create nothing.
    if (request) {
      return {
        skip: {
          id: bill.id,
          referenceId: request.id,
          deepLinkUrl: request.purchaseInvoiceId
            ? invoiceDeepLinkUrl(request.purchaseInvoiceId)
            : purchaseOrderDeepLinkUrl(request.purchaseOrderId!)
        }
      };
    }
    // A request's id is never an invoice id: without this the bill is staged
    // as Carbon-born and fails for an invoice that never existed.
    if (bill.remote_id?.startsWith(PAYMENT_REQUEST_ID_PREFIX)) {
      throw new Error(`Payment request ${bill.remote_id} no longer exists`);
    }
    const vendor = extractRampVendor(bill);
    if (!vendor.name)
      throw new Error("Bill has no vendor — cannot resolve a supplier");
    const supplierId = await resolveRampSupplier(
      ctx.client,
      ctx.companyId,
      vendor,
      "system",
      ctx.db
    );
    // GET /bills returns CurrencyAmount; its currency is authoritative, not the
    // company's base currency (the older flat currency_code is optional).
    const wireAmount = bill.amount as { currency_code?: string } | undefined;
    const currencyCode = wireAmount?.currency_code ?? bill.currency_code;
    if (!currencyCode) throw new Error("Ramp bill has no verified currency");
    const decimals = await getRampCurrencyDecimals(ctx, currencyCode);
    const exchangeRate = await getRampExchangeRate(ctx, currencyCode);
    const total = await normalizeVerifiedMinorAmount(
      ctx,
      bill.amount,
      currencyCode,
      "Bill total"
    );
    if (!total.ok) throw new Error(total.error);
    const built = await buildBillLines(ctx, bill, currencyCode);
    if ("error" in built) throw new Error(built.error);
    const difference = round(
      total.value - built.lines.reduce((sum, line) => sum + line.amount, 0),
      decimals
    );
    if (difference !== 0) {
      // Header charges can only use explicit, unambiguous bill coding. Never
      // choose an arbitrary account when the bill splits several dimensions.
      const coding = new Map(
        built.lines.map((line) => [
          JSON.stringify([line.accountId, line.costCenterId, line.projectId]),
          line
        ])
      );
      if (coding.size !== 1)
        throw new Error(
          "Bill total differs from its lines and adjustment coding is ambiguous"
        );
      const line = [...coding.values()][0]!;
      built.lines.push({
        accountId: line.accountId,
        costCenterId: line.costCenterId,
        projectId: line.projectId,
        amount: difference,
        description: "Ramp bill total adjustment"
      });
    }

    // GET uses purchase_order_id; retain plural compatibility with persisted
    // create payloads. Multi-PO bills are standalone and retain a clear memo.
    const rampPoIds = [
      ...new Set([
        ...(bill.purchase_order_ids ?? []),
        ...(typeof bill.purchase_order_id === "string"
          ? [bill.purchase_order_id]
          : [])
      ])
    ];
    const purchaseOrderId =
      rampPoIds.length === 1
        ? await ctx.mapping.getEntityId("ramp", rampPoIds[0]!, "purchaseOrder")
        : null;
    if (purchaseOrderId) {
      const references = built.lines.filter((line) => line.purchaseOrderLineId);
      if (references.length) {
        // Carbon pushes PO lines with external_id = Carbon purchaseOrderLine.id.
        // Resolve Ramp's line UUID through that verified external reference.
        const remotePo = await ramp.request<{
          line_items?: Array<{ id: string; external_id?: string | null }>;
        }>(
          "GET",
          `/developer/v1/purchase-orders/${encodeURIComponent(rampPoIds[0]!)}`
        );
        const ids = new Map(
          (remotePo.line_items ?? []).map((line) => [line.id, line.external_id])
        );
        for (const line of references) {
          const id = ids.get(line.purchaseOrderLineId!);
          if (id) line.purchaseOrderLineId = id;
          else delete line.purchaseOrderLineId; // explicitly coded G/L fallback
        }
      }
    } else {
      for (const line of built.lines) delete line.purchaseOrderLineId;
    }
    const staged = await stageOrResumeRampBill(ctx.db, {
      companyId: ctx.companyId,
      sourceId: bill.id,
      supplierId,
      supplierReference: (bill.invoice_number ?? "").trim(),
      currencyCode,
      exchangeRate,
      decimals,
      totalAmount: total.value,
      dateIssued: bill.issued_at?.slice(0, 10) ?? null,
      dateDue: bill.due_at?.slice(0, 10) ?? null,
      lines: built.lines,
      purchaseOrderId: purchaseOrderId ?? undefined,
      carbonBornInvoiceId: bill.remote_id,
      ...(rampPoIds.length > 1
        ? {
            memo: `Ramp bill ${bill.id} spans ${rampPoIds.length} purchase orders; posted standalone.`
          }
        : {})
    });
    // A line on a purchase order or a project keeps today's date by rule, so
    // asking for the bill's date would only be refused: post it once, today.
    const billDate = built.lines.some(
      (line) => line.purchaseOrderLineId || line.projectId
    )
      ? null
      : rampBillPostingDate(bill);
    const posted = await postRampInvoice(ctx, staged.invoiceRowId, billDate);
    if ("fail" in posted) throw new Error(posted.fail);
    if (staged.status === "Draft") {
      await attachBillDocuments(ctx, {
        invoiceRowId: staged.invoiceRowId,
        urls: bill.invoice_urls ?? []
      });
    }
    const item = {
      id: bill.id,
      referenceId: posted.readableId,
      deepLinkUrl: invoiceDeepLinkUrl(staged.invoiceRowId),
      ...(posted.datedToday
        ? {
            datedToday: `${posted.readableId} posted today, not on ${billDate}: ${posted.datedToday}`
          }
        : {})
    };
    return staged.status === "Draft" ? { ok: item } : { skip: item };
  } catch (error) {
    return {
      fail: {
        id: bill.id,
        message: error instanceof Error ? error.message : String(error)
      }
    };
  }
}

export async function syncRampBills(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined
): Promise<FamilyResult> {
  const { companyId, metadata } = ctx;
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  if (!isRampInboundFamilyEnabled("bills", metadata)) return result;

  const successful: DatedSyncItem[] = [];
  const failed: FailItem[] = [];
  let reconfirmed = 0;

  try {
    for await (const page of ramp.listBills({
      sync_ready: true,
      sync_status: "NOT_SYNCED"
    })) {
      const bills = (page as RampBill[]).filter((bill) =>
        isRampEntityInScope(entityId, bill.entity_id)
      );
      const requests = await findBillPaymentRequests(ctx, bills);
      for (const bill of bills) {
        const outcome = await syncBill(
          ctx,
          ramp,
          bill,
          bill.remote_id ? requests.get(bill.remote_id) : undefined
        );
        if ("ok" in outcome) {
          successful.push(outcome.ok);
        } else if ("skip" in outcome) {
          successful.push(outcome.skip);
          reconfirmed += 1;
        } else {
          failed.push(outcome.fail);
        }
      }
    }
    await resolveRampFamilyFailure(ctx, "bills");
  } catch (familyError) {
    logger.error("Ramp bills drain failed", { companyId, error: familyError });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "bills", familyError);
  }

  await confirmRampSyncs(ctx, result, {
    syncType: "BILL_SYNC",
    successful,
    failed
  });

  result.created = successful.length - reconfirmed;
  result.reconfirmed = reconfirmed;
  result.failed += failed.length;

  await recordRampSyncFailures(ctx, {
    entityType: "bill",
    direction: "pull-from-accounting",
    failures: failed
  });
  await resolveRampSyncOperations(ctx, {
    entityType: "bill",
    direction: "pull-from-accounting",
    entityIds: successful.map((item) => item.id)
  });
  // The bill synced, so this row is a note for the accountant: it stays until
  // skipped.
  await recordRampSyncFailures(ctx, {
    entityType: RAMP_BILL_DATE_ENTITY,
    direction: "pull-from-accounting",
    failures: successful.flatMap((item) =>
      item.datedToday ? [{ id: item.id, message: item.datedToday }] : []
    )
  });
  return result;
}

/**
 * The account a card-paid bill is paid from: the card liability account the
 * card charges post to. A supplier payment can only come from a Credit Card
 * account, so anything else is a setup error the bill payment reports.
 */
async function resolveRampCardPaymentAccount(
  ctx: RampSyncContext,
  accountId: string | undefined
): Promise<RampCardPaymentAccount> {
  // Card bill payments are skipped while no card account is named.
  if (!accountId) return { error: "No Ramp card liability account is set" };
  const account = await ctx.db
    .selectFrom("account")
    .innerJoin("company", "company.companyGroupId", "account.companyGroupId")
    .select("account.accountType")
    .where("company.id", "=", ctx.companyId)
    .where("account.id", "=", accountId)
    .executeTakeFirst();
  if (account?.accountType !== "Credit Card") {
    return {
      error:
        "The Ramp card liability account must be a Credit Card account. Move it into the Credit Cards group in the chart of accounts."
    };
  }
  return { accountId };
}

/**
 * `cardTransactionIds` are the card transactions of every card-paid bill this
 * run listed, which the charge sync must leave to the bill payment even when
 * its staging failed. Null when the listing failed, so they are unknown.
 */
export type RampBillPaymentsResult = FamilyResult & {
  cardTransactionIds: string[] | null;
};

export async function syncRampBillPayments(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined
): Promise<RampBillPaymentsResult> {
  const { companyId, metadata } = ctx;
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  // Bill payments ride the same gate as bills (no separate flag). With them
  // off, a card-paid bill's transaction is booked as a charge.
  if (!isRampInboundFamilyEnabled("billPayments", metadata)) {
    return { ...result, cardTransactionIds: [] };
  }
  const cardTransactionIds = new Set<string>();
  const card = await resolveRampCardPaymentAccount(
    ctx,
    metadata.cardLiabilityAccountId
  );

  // `successful`/`failed` are keyed by the Ramp payment, as the Sync Activity
  // ledger is. Ramp's BILL_PAYMENT_SYNC is keyed by the BILL (a batch payment
  // is one payment id shared by many bills), so each outcome is also fanned
  // out to every bill it settles for the confirm.
  const successful: SyncItem[] = [];
  const failed: FailItem[] = [];
  const confirmSuccessful: SyncItem[] = [];
  const confirmFailed: FailItem[] = [];
  let reconfirmed = 0;
  // Paid bills this run cannot book, keyed by the bill. Not failed to Ramp:
  // each is read again next run, and its row clears when its payment syncs.
  const unbooked: FailItem[] = [];
  const requestWarnings: FailItem[] = [];
  const baseDeps: Omit<RampBillPaymentDependencies, "getMappedInvoiceId"> = {
    companyId: ctx.companyId,
    baseCurrency: ctx.baseCurrency,
    statementBankAccountId: metadata.statementBankAccountId ?? null,
    card,
    db: ctx.db,
    client: ctx.client,
    normalizeAmount: (value: unknown, currencyCode: string, label: string) =>
      normalizeVerifiedMinorAmount(ctx, value, currencyCode, label),
    getExchangeRate: (currencyCode: string) =>
      getRampExchangeRate(ctx, currencyCode),
    invoiceDeepLinkUrl,
    purchaseOrderDeepLinkUrl
  };

  try {
    // Drain first: one Ramp payment can pay bills on different pages.
    const pending: RampBill[] = [];
    for await (const page of ramp.listBills({
      sync_ready: true,
      sync_status: "BILL_SYNCED"
    })) {
      for (const bill of page as RampBill[]) {
        if (!isRampEntityInScope(entityId, bill.entity_id)) continue;
        const route = rampBillPaymentRoute(bill.payment?.payment_method);
        if (route === "card") {
          for (const id of bill.payment?.details?.transaction_ids ?? []) {
            cardTransactionIds.add(id);
          }
        }
        if (bill.status !== BILL_PAID_STATUS) continue;
        if (!bill.payment) {
          unbooked.push({
            id: bill.id,
            message:
              "Ramp marks this bill paid but sent no payment, so Carbon cannot record one. Record the payment in Carbon if the bill was paid outside Ramp."
          });
          continue;
        }
        // A rail whose account the integration does not name is left for a
        // later run: neither confirmed nor failed to Ramp.
        if (
          (route === "bank" && !metadata.statementBankAccountId) ||
          (route === "card" && !metadata.cardLiabilityAccountId)
        ) {
          unbooked.push({
            id: bill.id,
            message:
              route === "bank"
                ? "Ramp paid this bill from a bank account, but the Ramp integration has no statement bank account. Set one in the Ramp settings."
                : "Ramp paid this bill by card, but the Ramp integration has no card liability account. Set one in the Ramp settings."
          });
          continue;
        }
        pending.push(bill);
      }
    }

    const [requests, state] = await Promise.all([
      findBillPaymentRequests(ctx, pending),
      loadRampBillPaymentPageState(ctx.db, ctx.companyId, {
        billIds: pending.map((bill) => bill.id),
        paymentIds: pending.flatMap((bill) =>
          bill.payment?.id ? [bill.payment.id] : []
        )
      })
    ]);
    // Every pending bill was looked up above, so a miss means unmapped.
    const deps: RampBillPaymentDependencies = {
      ...baseDeps,
      getMappedInvoiceId: async (billRemoteId) =>
        state.invoiceIds.get(billRemoteId) ?? null
    };
    const groups = groupRampBillsByPayment(
      pending.map((bill) => ({
        bill,
        // A bill made from a payment request pays that request; bills
        // pushed before requests existed keep their invoice mapping.
        request: bill.remote_id ? requests.get(bill.remote_id) : undefined
      }))
    );

    for (const group of groups) {
      const [{ bill, request }] = group as [RampPaidBill];
      const perBill = <T extends { id: string }>(item: T) =>
        group.map((member) => ({ ...item, id: member.bill.id }));
      const payment = bill.payment!;
      // Already in Carbon: confirm again without staging or posting. A batch
      // always re-checks that its payment settles every bill.
      const finished =
        group.length === 1 &&
        finishedRampBillPayment(deps, {
          paymentRampId: payment.id,
          postedPaymentId: payment.id
            ? state.postedPaymentIds.get(payment.id)
            : undefined,
          invoiceId: state.invoiceIds.get(bill.id),
          request
        });
      if (finished) {
        successful.push(finished);
        confirmSuccessful.push(...perBill(finished));
        reconfirmed += 1;
        continue;
      }

      const outcome =
        group.length > 1
          ? await syncRampBatchPayment(deps, group)
          : request
            ? await syncRampRequestPayment(deps, bill, payment, request)
            : await syncRampBillPayment(deps, bill, payment);
      const { warning, warnings } = outcome as {
        warning?: FailItem;
        warnings?: FailItem[];
      };
      if (warning) requestWarnings.push(warning);
      if (warnings) requestWarnings.push(...warnings);
      if ("ok" in outcome || "skip" in outcome) {
        const item = "ok" in outcome ? outcome.ok : outcome.skip;
        if ("skip" in outcome) reconfirmed += 1;
        successful.push(item);
        confirmSuccessful.push(...perBill(item));
      } else {
        failed.push(outcome.fail);
        confirmFailed.push(...perBill(outcome.fail));
      }
    }
    await resolveRampFamilyFailure(ctx, "billPayments");
  } catch (familyError) {
    logger.error("Ramp bill payments drain failed", {
      companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "billPayments", familyError);
  }

  await confirmRampSyncs(ctx, result, {
    syncType: "BILL_PAYMENT_SYNC",
    successful: confirmSuccessful,
    failed: confirmFailed
  });

  result.created = successful.length - reconfirmed;
  result.reconfirmed = reconfirmed;
  result.failed += failed.length;

  await recordRampSyncFailures(ctx, {
    entityType: "billPayment",
    direction: "pull-from-accounting",
    failures: [...failed, ...unbooked]
  });
  // Ramp paid a different amount than a request asked for.
  await recordRampSyncFailures(ctx, {
    entityType: "paymentRequest",
    direction: "pull-from-accounting",
    failures: requestWarnings
  });
  await resolveRampSyncOperations(ctx, {
    entityType: "billPayment",
    direction: "pull-from-accounting",
    // By payment, as a failure is recorded, and by bill, as `unbooked` is.
    entityIds: [...successful, ...confirmSuccessful].map((item) => item.id)
  });
  return {
    ...result,
    cardTransactionIds: result.error ? null : [...cardTransactionIds]
  };
}
