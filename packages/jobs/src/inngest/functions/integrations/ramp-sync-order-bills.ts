// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Bills for Carbon's purchase orders, when another system holds Ramp's
 * accounting connection.
 *
 * Every approved bill is Ramp's to book in that system. Carbon needs the ones
 * matched to its own orders, to clear what it received, so it reads approved
 * bills over a window, imports those, and leaves the rest alone. There is no
 * "ready to sync" list to drain: that status belongs to the other system, and
 * Carbon reports nothing back. So each run compares every bill with what it
 * imported, and a bill that changed or went away is voided in Carbon.
 *
 * The coding on these bills is in the other system's ids. An order line takes
 * its account from the order; any other line is translated through Carbon's
 * account mappings.
 */

import { posting } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import {
  accountingSyncOperationStatus,
  purchaseInvoiceStatus
} from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import {
  BILL_ADJUSTMENT_PROVIDERS,
  getAccountMappings
} from "@carbon/ee/accounting";
import {
  type ImportedRampBill,
  importedRampBillMetadata,
  isPostedRampBill,
  isRampInboundFamilyEnabled,
  isUnconfirmedRampBillLink,
  RAMP_BILL_ENTITY,
  RAMP_VOIDED_BILL_ENTITY,
  type RampBill,
  type RampClient,
  rampBillFingerprint,
  rampBillLines,
  rampBillPurchaseOrderIds,
  rampBillStanding,
  rampLineAccount,
  rampOwnsCodingSurface,
  readImportedRampBill
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { now } from "@internationalized/date";
import { sql } from "kysely";
import { MAX_REDRIVE_ATTEMPTS } from "./accounting-sync-operations";
import {
  attachBillDocuments,
  type DatedSyncItem,
  findBillPaymentRequests,
  finishRampBills,
  postRampInvoice,
  rampBillPostingDate
} from "./ramp-sync-bill";
import {
  type RampBillLine,
  stageOrResumeRampBill
} from "./ramp-sync-bill-stage";
import { recordRampFamilyError } from "./ramp-sync-observability";
import { readRampBill } from "./ramp-sync-paid-bills";
import { isRampEntityInScope } from "./ramp-sync-policy";
import {
  clearSettledRampRows,
  type FailItem,
  type FamilyResult,
  getRampCurrencyDecimals,
  getRampExchangeRate,
  invoiceDeepLinkUrl,
  normalizeVerifiedMinorAmount,
  type RampSyncContext,
  recordRampFamilyFailure,
  resolveRampFamilyFailure
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

/** How far back approved bills are read, by the day they were created. */
export const ORDER_BILL_LOOKBACK_DAYS = 180;

const lookbackStart = () =>
  now("UTC").subtract({ days: ORDER_BILL_LOOKBACK_DAYS }).toAbsoluteString();

/** A Carbon invoice that stands for a Ramp bill. */
type KnownBill = {
  billId: string;
  invoiceRowId: string;
  readableId: string;
  status: Database["public"]["Enums"]["purchaseInvoiceStatus"];
  imported: ImportedRampBill | null;
  linkedByHand: boolean;
};

type BilledOrder = {
  id: string;
  readableId: string;
  supplierId: string;
  /** The supplier's vendor in Ramp, when Carbon knows it. */
  rampVendorId: string | null;
};

type BillOutcome =
  | { ok: DatedSyncItem }
  | { skip: DatedSyncItem }
  | { fail: FailItem }
  /** Not a bill Carbon brings in. */
  | null;

async function loadKnownBills(
  ctx: RampSyncContext,
  billIds: string[]
): Promise<Map<string, KnownBill>> {
  if (billIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("purchaseInvoice as invoice", (join) =>
      join
        .onRef("invoice.id", "=", "mapping.entityId")
        .onRef("invoice.companyId", "=", "mapping.companyId")
    )
    .select([
      "mapping.externalId",
      "mapping.metadata",
      "invoice.id",
      "invoice.invoiceId",
      "invoice.status"
    ])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", RAMP_BILL_ENTITY)
    .where("mapping.externalId", "in", billIds)
    .execute();
  return new Map(
    rows.map((row) => [
      row.externalId!,
      {
        billId: row.externalId!,
        invoiceRowId: row.id,
        readableId: row.invoiceId,
        status: row.status,
        imported: readImportedRampBill(row.metadata),
        linkedByHand: isUnconfirmedRampBillLink(row.metadata)
      }
    ])
  );
}

/** The Carbon orders behind one page of bills, by their id in Ramp. */
async function loadBilledOrders(
  ctx: RampSyncContext,
  bills: RampBill[]
): Promise<Map<string, BilledOrder>> {
  const remoteIds = [...new Set(bills.flatMap(rampBillPurchaseOrderIds))];
  if (remoteIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("purchaseOrder as order", (join) =>
      join
        .onRef("order.id", "=", "mapping.entityId")
        .onRef("order.companyId", "=", "mapping.companyId")
    )
    .leftJoin("externalIntegrationMapping as vendor", (join) =>
      join
        .onRef("vendor.entityId", "=", "order.supplierId")
        .onRef("vendor.companyId", "=", "order.companyId")
        .on("vendor.integration", "=", "ramp")
        .on("vendor.entityType", "=", "vendor")
    )
    .select([
      "mapping.externalId as remoteId",
      "order.id",
      "order.purchaseOrderId",
      "order.supplierId",
      "vendor.externalId as rampVendorId"
    ])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", "purchaseOrder")
    .where("mapping.externalId", "in", remoteIds)
    .execute();
  return new Map(
    rows.map((row) => [
      row.remoteId!,
      {
        id: row.id,
        readableId: row.purchaseOrderId,
        supplierId: row.supplierId,
        rampVendorId: row.rampVendorId
      }
    ])
  );
}

/**
 * Carbon accounts by their id in the system that holds Ramp's connection.
 * Several Carbon accounts may map to one of its accounts; the lowest account
 * number wins, and all of them are the same account over there.
 */
export function carbonAccountsByRemoteId(
  mappings: { accountId: string; externalId: string | null }[]
): Map<string, string> {
  const accounts = new Map<string, string>();
  for (const { accountId, externalId } of mappings) {
    if (externalId && !accounts.has(externalId)) {
      accounts.set(externalId, accountId);
    }
  }
  return accounts;
}

/** Carbon's order line for each of the Ramp order's lines. */
async function readOrderLineIds(
  ramp: RampClient,
  remoteOrderId: string
): Promise<Map<string, string>> {
  const order = await ramp.request<{
    line_items?: Array<{ id: string; external_id?: string | null }>;
  }>(
    "GET",
    `/developer/v1/purchase-orders/${encodeURIComponent(remoteOrderId)}`
  );
  return new Map(
    (order.line_items ?? []).flatMap((line) =>
      line.external_id ? [[line.id, line.external_id] as const] : []
    )
  );
}

type OrderBillRun = {
  ctx: RampSyncContext;
  ramp: RampClient;
  /** Null when no accounting integration is connected to Carbon. */
  accountsByRemoteId: ReadonlyMap<string, string> | null;
  accountingIntegrationId: string | undefined;
  /**
   * Foreign bills that reached the accounting system after Carbon read them:
   * the bill's id there, by its id in Ramp.
   */
  arrived: Map<string, string>;
};

async function buildOrderBillLines(
  run: OrderBillRun,
  bill: RampBill,
  order: BilledOrder,
  remoteOrderId: string,
  currencyCode: string
): Promise<{ lines: RampBillLine[]; coding: ImportedRampBill["coding"] }> {
  const { ctx, ramp } = run;
  const items = rampBillLines(bill);
  if (items.length === 0) throw new Error("Bill has no line items to post");
  const orderLineIds = await readOrderLineIds(ramp, remoteOrderId);
  const orderLines = await ctx.db
    .selectFrom("purchaseOrderLine")
    .select([
      "id",
      "accountId",
      "costCenterId",
      "projectId",
      "projectElementId",
      "description"
    ])
    .where("purchaseOrderId", "=", order.id)
    .where("companyId", "=", ctx.companyId)
    .execute();
  const orderLineById = new Map(orderLines.map((line) => [line.id, line]));

  const lines: RampBillLine[] = [];
  const coding: ImportedRampBill["coding"] = [];
  for (const item of items) {
    const amount = await normalizeVerifiedMinorAmount(
      ctx,
      item.amount,
      currencyCode,
      "Bill line amount"
    );
    if (!amount.ok) throw new Error(amount.error);
    const account = rampLineAccount(item.accounting_field_selections);
    coding.push({
      accountId: account?.id ?? null,
      accountName: account?.name ?? null,
      amount: amount.value
    });

    const remoteLineId = item.purchase_order_line_item_id;
    const orderLine =
      typeof remoteLineId === "string"
        ? orderLineById.get(orderLineIds.get(remoteLineId) ?? "")
        : undefined;
    if (orderLine) {
      lines.push({
        accountId: orderLine.accountId,
        costCenterId: orderLine.costCenterId,
        projectId: orderLine.projectId,
        projectElementId: orderLine.projectElementId,
        amount: amount.value,
        purchaseOrderLineId: orderLine.id,
        ...(typeof item.quantity === "number"
          ? { quantity: item.quantity }
          : {}),
        description: item.memo ?? orderLine.description
      });
      continue;
    }

    if (!account) {
      throw new Error(
        "A bill line that is not matched to an order line has no account. Choose one in Ramp."
      );
    }
    const accountId = run.accountsByRemoteId?.get(account.id);
    if (!accountId) {
      throw new Error(
        `A bill line is coded to ${account.name ?? `account ${account.id}`}, which is not mapped to a Carbon account. Map it on the accounting integration's Accounts tab.`
      );
    }
    lines.push({
      accountId,
      costCenterId: null,
      projectId: null,
      amount: amount.value,
      description: item.memo ?? account.name
    });
  }
  if (!lines.some((line) => line.purchaseOrderLineId)) {
    throw new Error(
      `No line of this bill is matched to a line of ${order.readableId}. Match the lines in Ramp.`
    );
  }
  return { lines, coding };
}

/** Why the bill's vendor is not the order's supplier, or null when it is. */
function vendorMismatch(bill: RampBill, order: BilledOrder): string | null {
  const vendor = bill.vendor as
    | { id?: string; name?: string }
    | null
    | undefined;
  if (!vendor?.id || !order.rampVendorId) return null;
  return vendor.id === order.rampVendorId
    ? null
    : `The bill's vendor ${vendor.name ?? vendor.id} is not the supplier of ${order.readableId}`;
}

/** Import one approved bill, or resume the Draft an earlier run left. */
async function importOrderBill(
  run: OrderBillRun,
  bill: RampBill,
  order: BilledOrder,
  remoteOrderId: string
): Promise<Exclude<BillOutcome, null>> {
  const { ctx } = run;
  const mismatch = vendorMismatch(bill, order);
  if (mismatch) throw new Error(mismatch);

  const currencyCode =
    (bill.amount as { currency_code?: string } | undefined)?.currency_code ??
    bill.currency_code;
  if (!currencyCode) throw new Error("Ramp bill has no verified currency");
  const decimals = await getRampCurrencyDecimals(ctx, currencyCode);
  const total = await normalizeVerifiedMinorAmount(
    ctx,
    bill.amount,
    currencyCode,
    "Bill total"
  );
  if (!total.ok) throw new Error(total.error);
  const { lines, coding } = await buildOrderBillLines(
    run,
    bill,
    order,
    remoteOrderId,
    currencyCode
  );
  const lineTotal = round(
    lines.reduce((sum, line) => sum + line.amount, 0),
    decimals
  );
  if (lineTotal !== total.value) {
    throw new Error(
      `Bill total ${total.value} ${currencyCode} differs from its lines, ${lineTotal}`
    );
  }

  const staged = await stageOrResumeRampBill(ctx.db, {
    companyId: ctx.companyId,
    sourceId: bill.id,
    supplierId: order.supplierId,
    supplierReference: (bill.invoice_number ?? "").trim(),
    currencyCode,
    exchangeRate: await getRampExchangeRate(ctx, currencyCode),
    decimals,
    totalAmount: total.value,
    dateIssued: bill.issued_at?.slice(0, 10) ?? null,
    dateDue: bill.due_at?.slice(0, 10) ?? null,
    lines,
    purchaseOrderId: order.id,
    mappingMetadata: importedRampBillMetadata({
      fingerprint: rampBillFingerprint(bill),
      currencyCode,
      coding,
      remoteBillId: bill.remote_id
    })
  });
  const billDate = rampBillPostingDate(bill);
  const posted = await postRampInvoice(ctx, staged.invoiceRowId, billDate);
  if ("fail" in posted) throw new Error(posted.fail);
  if (staged.status === "Draft" && bill.invoice_urls?.length) {
    const invoice = await ctx.db
      .selectFrom("purchaseInvoice")
      .select("supplierInteractionId")
      .where("id", "=", staged.invoiceRowId)
      .where("companyId", "=", ctx.companyId)
      .executeTakeFirstOrThrow();
    await attachBillDocuments(ctx, {
      invoiceRowId: staged.invoiceRowId,
      urls: bill.invoice_urls,
      supplierInteractionId: invoice.supplierInteractionId
    });
  }
  const item: DatedSyncItem = {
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
}

/**
 * Take back the invoice of a bill that changed or went away in Ramp. Throws
 * with the reason when Carbon may not: the invoice is paid, or its period is
 * closed.
 */
async function releaseKnownBill(
  ctx: RampSyncContext,
  known: KnownBill,
  why: string
): Promise<void> {
  const { companyId, db } = ctx;
  const { invoiceRowId, readableId, status } = known;
  if (status === "Draft") {
    // Never posted: nothing to reverse. Deleting it takes its lines along.
    await db.transaction().execute(async (tx) => {
      const deleted = await tx
        .deleteFrom("purchaseInvoice")
        .where("id", "=", invoiceRowId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Draft")
        .returning("id")
        .executeTakeFirst();
      if (!deleted) {
        throw new Error(`${why}, and ${readableId} is no longer a Draft`);
      }
      await tx
        .deleteFrom("externalIntegrationMapping")
        .where("companyId", "=", companyId)
        .where("integration", "=", "ramp")
        .where("entityType", "=", RAMP_BILL_ENTITY)
        .where("entityId", "=", invoiceRowId)
        .execute();
    });
    return;
  }
  if (status !== "Voided") {
    if (!purchaseInvoiceStatus.is("posted", status)) {
      throw new Error(`${why}, and ${readableId} is ${status}`);
    }
    const voided = await posting(
      "post-purchase-invoice",
      { client: ctx.client, db, companyId, userId: "system" },
      { type: "void", invoiceId: invoiceRowId }
    );
    if (voided.error) {
      throw new Error(
        `${why}. Carbon could not void ${readableId}: ${voided.error.message}`
      );
    }
  }
  await db
    .updateTable("externalIntegrationMapping")
    .set({
      entityType: RAMP_VOIDED_BILL_ENTITY,
      allowDuplicateExternalId: true
    })
    .where("companyId", "=", companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", RAMP_BILL_ENTITY)
    .where("entityId", "=", invoiceRowId)
    .execute();
}

/** A bill as a person knows it: Sync Activity has only Ramp's id for it. */
function billName(bill: RampBill): string {
  const vendor = (bill.vendor as { name?: string } | null | undefined)?.name;
  return `Bill ${bill.invoice_number?.trim() || "with no number"}${vendor ? ` from ${vendor}` : ""}`;
}

/** One bill against what Carbon holds for it. */
async function syncOrderBill(
  run: OrderBillRun,
  bill: RampBill,
  known: KnownBill | undefined,
  orders: ReadonlyMap<string, BilledOrder>
): Promise<BillOutcome> {
  const { ctx } = run;
  try {
    // A bill Carbon pushed: Ramp has it from this invoice.
    if (known && !known.imported && !known.linkedByHand) return null;

    const standing = rampBillStanding(bill);
    if (standing === "waiting") return null;
    const remoteOrderIds = rampBillPurchaseOrderIds(bill);
    const remoteOrderId = remoteOrderIds.find((id) => orders.has(id));
    const order = remoteOrderId ? orders.get(remoteOrderId) : undefined;

    if (known?.imported) {
      if (standing === "gone") {
        await releaseKnownBill(
          ctx,
          known,
          "Ramp no longer has this bill for payment"
        );
        return null;
      }
      if (known.imported.fingerprint === rampBillFingerprint(bill)) {
        if (
          bill.remote_id &&
          !known.imported.remoteBillId &&
          known.imported.currencyCode !== ctx.baseCurrency
        ) {
          run.arrived.set(bill.id, bill.remote_id);
        }
        if (isPostedRampBill(known.status)) {
          return {
            skip: {
              id: bill.id,
              referenceId: known.readableId,
              deepLinkUrl: invoiceDeepLinkUrl(known.invoiceRowId)
            }
          };
        }
        if (known.status === "Voided") {
          throw new Error(
            `${known.readableId} for this bill was voided in Carbon, and Ramp still has the bill. Correct the bill in Ramp and Carbon brings it in again, or archive it there.`
          );
        }
      } else {
        await releaseKnownBill(ctx, known, "This bill changed in Ramp");
      }
    } else if (standing === "gone") {
      return null;
    }

    if (known?.linkedByHand) return await acceptHandLink(run, bill, order);
    if (!order || !remoteOrderId) return null;
    if (remoteOrderIds.length > 1) {
      throw new Error(
        `This bill covers ${remoteOrderIds.length} purchase orders. Split it in Ramp, one bill for each order.`
      );
    }
    return await importOrderBill(run, bill, order, remoteOrderId);
  } catch (error) {
    logger.warning("A Ramp order bill was not brought in", {
      companyId: ctx.companyId,
      billId: bill.id,
      error
    });
    return {
      fail: {
        id: bill.id,
        message: `${billName(bill)}: ${error instanceof Error ? error.message : String(error)}`
      }
    };
  }
}

/** The accounting integration that takes bill adjustments, if one does. */
const adjustedIntegration = ({ ctx, accountingIntegrationId }: OrderBillRun) =>
  ctx.metadata.sync.pushBillAdjustments &&
  accountingIntegrationId &&
  BILL_ADJUSTMENT_PROVIDERS.has(accountingIntegrationId)
    ? accountingIntegrationId
    : null;

/** Journals that went out with this reason and are to be sent again. */
const sendJournalsAgain = (
  ctx: RampSyncContext,
  integration: string,
  errorCode: "FAMILY_OFF" | "DEPENDENCY_FAILED"
) =>
  ctx.db
    .updateTable("accountingSyncOperation")
    .set({
      status: "Pending",
      errorCode: null,
      errorMessage: null,
      updatedBy: "system",
      updatedAt: datetime.timestamp()
    })
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", integration)
    .where("entityType", "=", "journalEntry")
    .where("direction", "=", "push-to-accounting")
    .where("status", "in", accountingSyncOperationStatus.from("Pending"))
    .where("errorCode", "=", errorCode);

/**
 * Send the adjustment of an invoice posted before it was linked to its bill.
 * Its journal was recorded as excluded, because payables are Ramp's to post,
 * and a journal with an outcome is not planned again.
 */
async function sendLinkedBillAdjustment(
  run: OrderBillRun,
  invoiceRowId: string
): Promise<void> {
  const { ctx } = run;
  const integration = adjustedIntegration(run);
  if (!integration) return;
  await sendJournalsAgain(ctx, integration, "FAMILY_OFF")
    .where("entityId", "in", (eb) =>
      eb
        .selectFrom("journalLine")
        .select("journalLine.journalId")
        .where("journalLine.companyId", "=", ctx.companyId)
        .where("journalLine.documentType", "=", "Invoice")
        .where("journalLine.documentId", "=", invoiceRowId)
    )
    .execute();
}

/**
 * Send the adjustments of foreign bills that waited for the bill itself. Ramp
 * puts a bill in the accounting system after it is approved, often after
 * Carbon posted it, and only the bill there says what it was converted to. One
 * that went away meanwhile is released too, to record that nothing is due.
 */
async function sendWaitingBillAdjustments(run: OrderBillRun): Promise<void> {
  const { ctx, arrived } = run;
  const integration = adjustedIntegration(run);
  if (!integration) return;
  if (arrived.size > 0) {
    const bills = sql.join(
      [...arrived].map(
        ([billId, remoteBillId]) =>
          sql`(${billId}::text, ${remoteBillId}::text)`
      )
    );
    await sql`
      UPDATE "externalIntegrationMapping" AS mapping
      SET "metadata" = jsonb_set(mapping."metadata", '{importedBill,remoteBillId}', to_jsonb(arrived."remoteBillId"))
      FROM (VALUES ${bills}) AS arrived ("billId", "remoteBillId")
      WHERE mapping."companyId" = ${ctx.companyId}
        AND mapping."integration" = 'ramp'
        AND mapping."entityType" = ${RAMP_BILL_ENTITY}
        AND mapping."externalId" = arrived."billId"
        AND mapping."metadata"->'importedBill' IS NOT NULL`.execute(ctx.db);
  }
  await sendJournalsAgain(ctx, integration, "DEPENDENCY_FAILED")
    .where("attemptCount", "<", MAX_REDRIVE_ATTEMPTS)
    .where("entityId", "in", (eb) =>
      eb
        .selectFrom("journalLine")
        .innerJoin("externalIntegrationMapping as mapping", (join) =>
          join
            .onRef("mapping.entityId", "=", "journalLine.documentId")
            .onRef("mapping.companyId", "=", "journalLine.companyId")
        )
        .select("journalLine.journalId")
        .where("journalLine.companyId", "=", ctx.companyId)
        .where("journalLine.documentType", "=", "Invoice")
        .where("mapping.integration", "=", "ramp")
        .where((on) =>
          on.or([
            on("mapping.entityType", "=", RAMP_VOIDED_BILL_ENTITY),
            on.and([
              on("mapping.entityType", "=", RAMP_BILL_ENTITY),
              sql<boolean>`"mapping"."metadata"->'importedBill'->>'remoteBillId' IS NOT NULL`
            ])
          ])
        )
    )
    .execute();
}

/** The supplier a bill with no Carbon order belongs to, when that is certain. */
async function findBillSupplier(
  ctx: RampSyncContext,
  bill: RampBill
): Promise<string | null> {
  const vendor = bill.vendor as
    | { id?: string; name?: string }
    | null
    | undefined;
  if (vendor?.id) {
    const mapped = await ctx.mapping.getEntityId("ramp", vendor.id, "vendor");
    if (mapped) return mapped;
  }
  if (!vendor?.name) return null;
  const matches = await ctx.db
    .selectFrom("supplier")
    .select("id")
    .where("companyId", "=", ctx.companyId)
    .where(sql`lower("name")`, "=", vendor.name.trim().toLowerCase())
    .limit(2)
    .execute();
  return matches.length === 1 ? matches[0]!.id : null;
}

/**
 * Accept an invoice a person linked to this bill: staging compares supplier,
 * currency, number and total, and replaces the link's marker.
 */
async function acceptHandLink(
  run: OrderBillRun,
  bill: RampBill,
  order: BilledOrder | undefined
): Promise<Exclude<BillOutcome, null>> {
  const { ctx } = run;
  const supplierId = order?.supplierId ?? (await findBillSupplier(ctx, bill));
  if (!supplierId) {
    throw new Error("The bill's vendor is not one supplier in Carbon");
  }
  const currencyCode =
    (bill.amount as { currency_code?: string } | undefined)?.currency_code ??
    bill.currency_code;
  if (!currencyCode) throw new Error("Ramp bill has no verified currency");
  const total = await normalizeVerifiedMinorAmount(
    ctx,
    bill.amount,
    currencyCode,
    "Bill total"
  );
  if (!total.ok) throw new Error(total.error);
  const coding: ImportedRampBill["coding"] = [];
  for (const item of rampBillLines(bill)) {
    const amount = await normalizeVerifiedMinorAmount(
      ctx,
      item.amount,
      currencyCode,
      "Bill line amount"
    );
    if (!amount.ok) throw new Error(amount.error);
    const account = rampLineAccount(item.accounting_field_selections);
    coding.push({
      accountId: account?.id ?? null,
      accountName: account?.name ?? null,
      amount: amount.value
    });
  }
  const staged = await stageOrResumeRampBill(ctx.db, {
    companyId: ctx.companyId,
    sourceId: bill.id,
    supplierId,
    supplierReference: (bill.invoice_number ?? "").trim(),
    currencyCode,
    exchangeRate: await getRampExchangeRate(ctx, currencyCode),
    decimals: await getRampCurrencyDecimals(ctx, currencyCode),
    totalAmount: total.value,
    dateIssued: null,
    dateDue: null,
    lines: coding.map((line) => ({
      accountId: null,
      costCenterId: null,
      projectId: null,
      amount: line.amount,
      description: null
    })),
    mappingMetadata: importedRampBillMetadata({
      fingerprint: rampBillFingerprint(bill),
      currencyCode,
      coding,
      remoteBillId: bill.remote_id
    })
  });
  const posted = await postRampInvoice(ctx, staged.invoiceRowId);
  if ("fail" in posted) throw new Error(posted.fail);
  await sendLinkedBillAdjustment(run, staged.invoiceRowId);
  return {
    skip: {
      id: bill.id,
      referenceId: posted.readableId,
      deepLinkUrl: invoiceDeepLinkUrl(staged.invoiceRowId)
    }
  };
}

/**
 * Imported or linked bills the listing did not show, whose invoice nobody has
 * paid: archived, rejected, back in approval, or older than the window. A paid
 * bill is left out, because Ramp archives none.
 */
async function findUnlistedBillIds(
  ctx: RampSyncContext,
  listed: ReadonlySet<string>
): Promise<string[]> {
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("purchaseInvoice as invoice", (join) =>
      join
        .onRef("invoice.id", "=", "mapping.entityId")
        .onRef("invoice.companyId", "=", "mapping.companyId")
    )
    .select(["mapping.externalId", "mapping.metadata"])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", RAMP_BILL_ENTITY)
    .where("mapping.createdAt", ">=", lookbackStart())
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("invoiceSettlement as settlement")
            .innerJoin("payment", (join) =>
              join
                .onRef("payment.id", "=", "settlement.paymentId")
                .onRef("payment.companyId", "=", "settlement.companyId")
            )
            .select("settlement.id")
            .whereRef("settlement.targetPurchaseInvoiceId", "=", "invoice.id")
            .whereRef("settlement.companyId", "=", "invoice.companyId")
            .where("payment.status", "=", "Posted")
        )
      )
    )
    .execute();
  return rows.flatMap((row) =>
    row.externalId &&
    !listed.has(row.externalId) &&
    (readImportedRampBill(row.metadata) ||
      isUnconfirmedRampBillLink(row.metadata))
      ? [row.externalId]
      : []
  );
}

/**
 * Bring the bills for Carbon's purchase orders into Carbon as posted purchase
 * invoices, and take back those that changed or went away in Ramp.
 *
 * @param accountingIntegrationId - The accounting integration whose account ids
 * Ramp's coding uses. Without one, only a bill whose every line is matched to
 * an order line can come in.
 */
export async function syncRampOrderBills(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined,
  accountingIntegrationId: string | undefined
): Promise<FamilyResult> {
  const { companyId, metadata } = ctx;
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  if (
    rampOwnsCodingSurface(metadata) ||
    !isRampInboundFamilyEnabled("bills", metadata)
  ) {
    return result;
  }

  const successful: DatedSyncItem[] = [];
  const failed: FailItem[] = [];
  let reconfirmed = 0;
  const take = (outcome: BillOutcome) => {
    if (!outcome) return;
    if ("fail" in outcome) {
      failed.push(outcome.fail);
    } else if ("ok" in outcome) {
      successful.push(outcome.ok);
    } else {
      successful.push(outcome.skip);
      reconfirmed += 1;
    }
  };

  try {
    let accountsByRemoteId: Map<string, string> | null = null;
    if (accountingIntegrationId) {
      const mappings = await getAccountMappings(ctx.db, {
        companyId,
        integration: accountingIntegrationId
      });
      if (mappings.error) {
        throw new Error(`Failed to load account mappings: ${mappings.error}`);
      }
      accountsByRemoteId = carbonAccountsByRemoteId(mappings.data ?? []);
    }
    const run: OrderBillRun = {
      ctx,
      ramp,
      accountsByRemoteId,
      accountingIntegrationId,
      arrived: new Map()
    };

    const handled = new Set<string>();
    const syncPage = async (bills: RampBill[], which: "known" | "all") => {
      const [known, orders, requests] = await Promise.all([
        loadKnownBills(
          ctx,
          bills.map((bill) => bill.id)
        ),
        loadBilledOrders(ctx, bills),
        findBillPaymentRequests(ctx, bills)
      ]);
      for (const bill of bills) {
        // A bill made from a payment request asks for money Carbon already owes.
        if (bill.remote_id && requests.has(bill.remote_id)) continue;
        if (handled.has(bill.id)) continue;
        if (which === "known" && !known.has(bill.id)) continue;
        handled.add(bill.id);
        take(await syncOrderBill(run, bill, known.get(bill.id), orders));
      }
    };

    const listed = new Set<string>();
    const pages: RampBill[][] = [];
    for await (const page of ramp.listBills({
      approval_status: "APPROVED",
      from_created_at: lookbackStart()
    })) {
      const bills = (page as RampBill[]).filter((bill) =>
        isRampEntityInScope(entityId, bill.entity_id)
      );
      for (const bill of bills) listed.add(bill.id);
      pages.push(bills);
    }

    // What Carbon holds comes first, so a bill deleted or lowered in Ramp gives
    // its quantity back to the order before the bill that replaces it.
    for (const billId of await findUnlistedBillIds(ctx, listed)) {
      const bill = await readRampBill(ramp, billId);
      await syncPage(
        [bill ?? { id: billId, archived_at: now("UTC").toAbsoluteString() }],
        "known"
      );
    }
    for (const page of pages) await syncPage(page, "known");
    for (const page of pages) await syncPage(page, "all");
    await sendWaitingBillAdjustments(run);
    await clearSettledRampRows(
      ctx,
      RAMP_BILL_ENTITY,
      failed.map((item) => item.id)
    );
    await resolveRampFamilyFailure(ctx, "bills");
  } catch (familyError) {
    logger.error("Ramp order bills drain failed", {
      companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "bills", familyError);
  }

  return finishRampBills(ctx, result, { successful, failed, reconfirmed });
}
