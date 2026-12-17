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
import type { KyselyTx } from "@carbon/database/client";
import { purchaseInvoiceStatus } from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { getAccountMappings } from "@carbon/ee/accounting";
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
  rampAccountingIntegration,
  rampBillFingerprint,
  rampBillPurchaseOrderIds,
  rampBillStanding,
  rampOwnsCodingSurface,
  readImportedRampBill
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import { now } from "@internationalized/date";
import { sql } from "kysely";
import { z } from "zod";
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
import {
  acceptHandLink,
  type BilledOrder,
  type BillOutcome,
  type KnownBill,
  type OrderBillRun,
  readBillCoding,
  readBillTotal,
  sendWaitingBillAdjustments
} from "./ramp-sync-order-bill-adjustments";
import { readRampBill } from "./ramp-sync-paid-bills";
import { isRampEntityInScope } from "./ramp-sync-policy";
import {
  clearSettledRampRows,
  type FailItem,
  type FamilyResult,
  getRampCurrencyDecimals,
  getRampExchangeRate,
  invoiceDeepLinkUrl,
  type RampSyncContext,
  recordRampFamilyFailure,
  resolveRampFamilyFailure
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

/** How far back approved bills are read, by the day they were created. */
const ORDER_BILL_LOOKBACK_DAYS = 180;

const lookbackStart = () =>
  now("UTC").subtract({ days: ORDER_BILL_LOOKBACK_DAYS }).toAbsoluteString();

/** Bills looked up at a time: a page of Ramp's listing. */
const BILL_BATCH_SIZE = 100;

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
function carbonAccountsByRemoteId(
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
  const order = await ramp.getPurchaseOrder(remoteOrderId);
  return new Map(
    (order.line_items ?? []).flatMap((line) =>
      line.external_id ? [[line.id, line.external_id] as const] : []
    )
  );
}

async function buildOrderBillLines(
  run: OrderBillRun,
  bill: RampBill,
  order: BilledOrder,
  remoteOrderId: string,
  currencyCode: string
): Promise<{ lines: RampBillLine[]; coding: ImportedRampBill["coding"] }> {
  const { ctx, ramp } = run;
  const coded = await readBillCoding(ctx, bill, currencyCode);
  if (coded.length === 0) throw new Error("Bill has no line items to post");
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
  for (const { item, coding } of coded) {
    const remoteLineId = item.purchase_order_line_item_id;
    const orderLine = remoteLineId
      ? orderLineById.get(orderLineIds.get(remoteLineId) ?? "")
      : undefined;
    if (orderLine) {
      lines.push({
        accountId: orderLine.accountId,
        costCenterId: orderLine.costCenterId,
        projectId: orderLine.projectId,
        projectElementId: orderLine.projectElementId,
        amount: coding.amount,
        purchaseOrderLineId: orderLine.id,
        ...(typeof item.quantity === "number"
          ? { quantity: item.quantity }
          : {}),
        description: item.memo ?? orderLine.description
      });
      continue;
    }

    if (!coding.accountId) {
      throw new Error(
        "A bill line that is not matched to an order line has no account. Choose one in Ramp."
      );
    }
    const accountName = coding.accountName ?? `account ${coding.accountId}`;
    if (!run.accountsByRemoteId) {
      throw new Error(
        `A bill line is coded to ${accountName}, and Ramp's accounting connection is not an accounting integration in Carbon, so Carbon cannot read the account. Match the line to an order line in Ramp.`
      );
    }
    const accountId = run.accountsByRemoteId.get(coding.accountId);
    if (!accountId) {
      throw new Error(
        `A bill line is coded to ${accountName}, which is not mapped to a Carbon account. Map it on the accounting integration's Accounts tab.`
      );
    }
    lines.push({
      accountId,
      costCenterId: null,
      projectId: null,
      amount: coding.amount,
      description: item.memo ?? coding.accountName
    });
  }
  if (!lines.some((line) => line.purchaseOrderLineId)) {
    throw new Error(
      `No line of this bill is matched to a line of ${order.readableId}. Match the lines in Ramp.`
    );
  }
  return { lines, coding: coded.map((line) => line.coding) };
}

/** Why the bill's vendor is not the order's supplier, or null when it is. */
function vendorMismatch(bill: RampBill, order: BilledOrder): string | null {
  const { vendor } = bill;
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

  const { currencyCode, total } = await readBillTotal(ctx, bill);
  const decimals = await getRampCurrencyDecimals(ctx, currencyCode);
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
  if (lineTotal !== total) {
    throw new Error(
      `Bill total ${total} ${currencyCode} differs from its lines, ${lineTotal}`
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
    totalAmount: total,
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
    // Never posted: nothing to reverse. Deleting it takes its lines along,
    // and staging made its interaction for it alone.
    await db.transaction().execute(async (tx) => {
      const deleted = await tx
        .deleteFrom("purchaseInvoice")
        .where("id", "=", invoiceRowId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Draft")
        .returning("supplierInteractionId")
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
      await deleteUnusedInteraction(
        tx,
        companyId,
        deleted.supplierInteractionId
      );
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
  const moved = await db
    .updateTable("externalIntegrationMapping")
    .set({
      entityType: RAMP_VOIDED_BILL_ENTITY,
      allowDuplicateExternalId: true
    })
    .where("companyId", "=", companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", RAMP_BILL_ENTITY)
    .where("entityId", "=", invoiceRowId)
    .returning("id")
    .execute();
  if (moved.length === 0) {
    throw new Error(
      `${why}, and ${readableId} is no longer linked to this bill in Carbon`
    );
  }
}

/**
 * Delete an interaction no document refers to any more. The documents that
 * keep one are those whose foreign key restricts its delete, checked by id as
 * the keys are.
 */
async function deleteUnusedInteraction(
  tx: KyselyTx,
  companyId: string,
  interactionId: string
): Promise<void> {
  const referredBy = (
    table: "purchaseInvoice" | "purchaseOrder" | "receipt" | "supplierQuote"
  ) =>
    sql<boolean>`EXISTS (SELECT 1 FROM ${sql.table(table)} WHERE "supplierInteractionId" = ${interactionId})`;
  await tx
    .deleteFrom("supplierInteraction")
    .where("id", "=", interactionId)
    .where("companyId", "=", companyId)
    .where((eb) =>
      eb.not(
        eb.or([
          referredBy("purchaseInvoice"),
          referredBy("purchaseOrder"),
          referredBy("receipt"),
          referredBy("supplierQuote")
        ])
      )
    )
    .execute();
}

/** A bill as a person knows it: Sync Activity has only Ramp's id for it. */
function billName(bill: RampBill): string {
  const vendor = bill.vendor?.name;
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
    .select("mapping.externalId")
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", RAMP_BILL_ENTITY)
    .where("mapping.createdAt", ">=", lookbackStart())
    // Imported, or linked by hand (`isUnconfirmedRampBillLink`).
    .where(
      sql<boolean>`("mapping"."metadata" ? 'importedBill' OR "mapping"."metadata"->'linkedByHand' = 'true'::jsonb)`
    )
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
  return rows.flatMap(({ externalId }) =>
    externalId && !listed.has(externalId) ? [externalId] : []
  );
}

/**
 * The bills of these ids as Ramp holds them now. A bill Ramp no longer has
 * comes back archived; one Ramp answers in a form Carbon cannot read fails on
 * its own, so the rest still sync.
 */
async function readUnlistedBills(
  ramp: RampClient,
  billIds: string[],
  failed: FailItem[]
): Promise<RampBill[]> {
  const bills: RampBill[] = [];
  for (const billId of billIds) {
    try {
      bills.push(
        (await readRampBill(ramp, billId)) ?? {
          id: billId,
          archived_at: now("UTC").toAbsoluteString()
        }
      );
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      failed.push({
        id: billId,
        message: `Carbon cannot read Ramp's answer for this bill: ${z.prettifyError(error)}`
      });
    }
  }
  return bills;
}

/** One batch of bills with what Carbon holds for them. */
type BillBatch = {
  bills: RampBill[];
  known: Map<string, KnownBill>;
  orders: Map<string, BilledOrder>;
  /** Payment requests the bills were made from, by the bill's remote id. */
  requests: Awaited<ReturnType<typeof findBillPaymentRequests>>;
};

async function loadBillBatch(
  ctx: RampSyncContext,
  bills: RampBill[]
): Promise<BillBatch> {
  const [known, orders, requests] = await Promise.all([
    loadKnownBills(
      ctx,
      bills.map((bill) => bill.id)
    ),
    loadBilledOrders(ctx, bills),
    findBillPaymentRequests(ctx, bills)
  ]);
  return { bills, known, orders, requests };
}

/**
 * Bring the bills for Carbon's purchase orders into Carbon as posted purchase
 * invoices, and take back those that changed or went away in Ramp.
 *
 * @param accountingIntegrationId - Carbon's accounting integration. Ramp's
 * coding is read through its account mappings only when it holds Ramp's
 * accounting connection (`rampAccountingIntegration`); otherwise only a bill
 * whose every line is matched to an order line can come in.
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
    const accounting = rampAccountingIntegration(
      metadata.accountingConnectionProvider,
      accountingIntegrationId
    );
    let accountsByRemoteId: Map<string, string> | null = null;
    if (accounting) {
      const mappings = await getAccountMappings(ctx.db, {
        companyId,
        integration: accounting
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
      accountingIntegrationId: accounting,
      arrived: new Map()
    };

    const handled = new Set<string>();
    const syncBatch = async (batch: BillBatch, which: "known" | "all") => {
      for (const bill of batch.bills) {
        // A bill made from a payment request asks for money Carbon already owes.
        if (bill.remote_id && batch.requests.has(bill.remote_id)) continue;
        if (handled.has(bill.id)) continue;
        if (which === "known" && !batch.known.has(bill.id)) continue;
        handled.add(bill.id);
        take(
          await syncOrderBill(run, bill, batch.known.get(bill.id), batch.orders)
        );
      }
    };

    const listed = new Set<string>();
    const pages: RampBill[][] = [];
    for await (const page of ramp.listBills({
      approval_status: "APPROVED",
      from_created_at: lookbackStart()
    })) {
      const bills = page.filter((bill) =>
        isRampEntityInScope(entityId, bill.entity_id)
      );
      for (const bill of bills) listed.add(bill.id);
      pages.push(bills);
    }

    // What Carbon holds comes first, so a bill deleted or lowered in Ramp gives
    // its quantity back to the order before the bill that replaces it. A bill
    // the "known" pass leaves is not one Carbon holds, so the "all" pass reuses
    // the batch's lookups.
    const unlisted = await readUnlistedBills(
      ramp,
      await findUnlistedBillIds(ctx, listed),
      failed
    );
    for (const bills of chunkArray(unlisted, BILL_BATCH_SIZE)) {
      await syncBatch(await loadBillBatch(ctx, bills), "known");
    }
    const batches: BillBatch[] = [];
    for (const bills of pages) {
      const batch = await loadBillBatch(ctx, bills);
      batches.push(batch);
      await syncBatch(batch, "known");
    }
    for (const batch of batches) await syncBatch(batch, "all");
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
