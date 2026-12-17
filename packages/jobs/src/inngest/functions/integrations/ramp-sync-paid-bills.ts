// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Paid bills when another system holds Ramp's accounting connection.
 *
 * That system marks a bill's payment synced on its own schedule, and Ramp then
 * leaves the bill out of the "payment still to sync" listing the seat holder
 * reads. So this listing goes by when a bill was paid, keeps the bills Carbon
 * knows, and leaves the payment mapping to make it repeatable. It also tells
 * Carbon about a payment Ramp took back.
 */

import { posting } from "@carbon/api/postings.server";
import {
  findPaymentRequests,
  PAYMENT_REQUEST_ID_PREFIX
} from "@carbon/database/payment-requests";
import {
  RAMP_BILL_ENTITY,
  RampApiError,
  type RampBill,
  type RampClient,
  type RampIntegrationMetadata,
  rampOwnsCodingSurface
} from "@carbon/ee/ramp.server";
import { now } from "@internationalized/date";
import { sql } from "kysely";
import { isRampEntityInScope } from "./ramp-sync-policy";
import type { FailItem, RampSyncContext } from "./ramp-sync-shared";

/** How long after a payment Carbon still reads it, and notices its reversal. */
const PAID_BILL_LOOKBACK_DAYS = 60;

const lookbackStart = () =>
  now("UTC").subtract({ days: PAID_BILL_LOOKBACK_DAYS }).toAbsoluteString();

/** Whether this install reads every paid bill it knows, synced or not. */
function readsEveryPaidBill(
  metadata: Pick<RampIntegrationMetadata, "syncMode" | "sync">
): boolean {
  return !rampOwnsCodingSurface(metadata) && metadata.sync.pullPaidBills;
}

/** The bill listing a payments run reads. */
function paidBillQuery(
  metadata: Pick<RampIntegrationMetadata, "syncMode" | "sync">
): Record<string, string | boolean> {
  return readsEveryPaidBill(metadata)
    ? { payment_status: "PAID", from_paid_at: lookbackStart() }
    : { sync_ready: true, sync_status: "BILL_SYNCED" };
}

/** The payment requests Carbon made these bills from. */
const requestIdsOf = (bills: RampBill[]): string[] =>
  bills.flatMap((bill) =>
    bill.remote_id?.startsWith(PAYMENT_REQUEST_ID_PREFIX)
      ? [bill.remote_id]
      : []
  );

/**
 * The bills of one page that Carbon knows: it imported them, pushed them, a
 * person linked them, or a payment request made them. The rest were only ever
 * between Ramp and the accounting system.
 */
async function keepKnownBills(
  ctx: RampSyncContext,
  bills: RampBill[]
): Promise<RampBill[]> {
  if (bills.length === 0) return [];
  const [mappings, requests] = await Promise.all([
    ctx.db
      .selectFrom("externalIntegrationMapping")
      .select("externalId")
      .where("companyId", "=", ctx.companyId)
      .where("integration", "=", "ramp")
      .where("entityType", "=", RAMP_BILL_ENTITY)
      .where(
        "externalId",
        "in",
        bills.map((bill) => bill.id)
      )
      .execute(),
    findPaymentRequests(ctx.db, ctx.companyId, requestIdsOf(bills))
  ]);
  const mapped = new Set(mappings.map((row) => row.externalId));
  return bills.filter(
    (bill) =>
      mapped.has(bill.id) || (bill.remote_id && requests.has(bill.remote_id))
  );
}

/** Ramp's method for a bill that a person marked as paid: Ramp paid nothing. */
const PAID_OUTSIDE_RAMP = "PAID_MANUALLY";

/** Whether a person marked this bill as paid, and Ramp paid nothing. */
const isPaidOutsideRamp = (bill: Pick<RampBill, "payment">): boolean =>
  bill.payment?.payment_method === PAID_OUTSIDE_RAMP;

/**
 * Bills paid outside Ramp, by what Carbon holds for them. Ramp does not say
 * which account paid, so a person records the payment. Each is keyed by its
 * Ramp payment: `open` asks for it, and `settled` has it.
 */
async function sortBillsPaidOutsideRamp(
  ctx: RampSyncContext,
  bills: RampBill[]
): Promise<{ open: FailItem[]; settled: string[] }> {
  if (bills.length === 0) return { open: [], settled: [] };
  const [invoices, requests] = await Promise.all([
    ctx.db
      .selectFrom("externalIntegrationMapping as mapping")
      // The view: the table does not hold whether an invoice is paid.
      .innerJoin("purchaseInvoices as invoice", (join) =>
        join
          .onRef("invoice.id", "=", "mapping.entityId")
          .onRef("invoice.companyId", "=", "mapping.companyId")
      )
      .select(["mapping.externalId", "invoice.invoiceId", "invoice.status"])
      .where("mapping.companyId", "=", ctx.companyId)
      .where("mapping.integration", "=", "ramp")
      .where("mapping.entityType", "=", RAMP_BILL_ENTITY)
      .where(
        "mapping.externalId",
        "in",
        bills.map((bill) => bill.id)
      )
      .execute(),
    findPaymentRequests(ctx.db, ctx.companyId, requestIdsOf(bills))
  ]);
  const invoiceByBill = new Map(invoices.map((row) => [row.externalId, row]));
  const open: FailItem[] = [];
  const settled: string[] = [];
  for (const bill of bills) {
    const id = bill.payment?.id ?? bill.id;
    const invoice = invoiceByBill.get(bill.id);
    const request = bill.remote_id ? requests.get(bill.remote_id) : undefined;
    if (invoice?.status === "Paid" || request?.status === "Paid") {
      settled.push(id);
      continue;
    }
    open.push({
      id,
      message: `This bill was marked as paid in Ramp, and Ramp does not say from which account. Record the payment of ${invoice?.invoiceId ?? `invoice ${bill.invoice_number ?? bill.id}`} in Carbon.`
    });
  }
  return { open, settled };
}

/** Whether Ramp still shows this bill as paid by this payment. */
function paymentStands(
  bill: Pick<RampBill, "status" | "payment">,
  rampPaymentId: string
): boolean {
  return bill.status === "PAID" && bill.payment?.id === rampPaymentId;
}

/**
 * What Ramp says about a payment Carbon recorded, from every bill it paid:
 * it stands, it was taken back, or it was taken back for some bills only.
 * No bill to ask leaves it standing: a missing answer is not a reversal.
 */
export function paymentVerdict(
  bills: Pick<RampBill, "status" | "payment">[],
  rampPaymentId: string
): "stands" | "reversed" | "partly-reversed" {
  const standing = bills.filter((bill) => paymentStands(bill, rampPaymentId));
  if (standing.length === bills.length) return "stands";
  return standing.length === 0 ? "reversed" : "partly-reversed";
}

type RecordedPayment = {
  paymentRowId: string;
  readableId: string;
  rampPaymentId: string;
  /** The Ramp bills this payment settled in Carbon. */
  billIds: string[];
  /** Payment requests it settled: Ramp finds their bills by remote id. */
  requestIds: string[];
};

/**
 * The payments a listing showed as standing: for each Ramp payment id, the
 * bills it paid there, by bill id and by the remote id Carbon gave the bill.
 */
export class StandingPayments {
  private readonly bills = new Map<string, Set<string>>();

  add(bill: Pick<RampBill, "id" | "remote_id" | "status" | "payment">): void {
    const paymentId = bill.payment?.id;
    if (!paymentId || !paymentStands(bill, paymentId)) return;
    const paid = this.bills.get(paymentId) ?? new Set<string>();
    paid.add(bill.id);
    if (bill.remote_id) paid.add(bill.remote_id);
    this.bills.set(paymentId, paid);
  }

  /** Whether the payment still pays every one of these bills. */
  covers(paymentId: string, bills: string[]): boolean {
    const paid = this.bills.get(paymentId);
    return !!paid && bills.every((bill) => paid.has(bill));
  }
}

/** Recent posted payments from Ramp that the listing did not show in full. */
async function loadRecordedPayments(
  ctx: RampSyncContext,
  standing: StandingPayments
): Promise<RecordedPayment[]> {
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("payment", (join) =>
      join
        .on("payment.id", "=", sql`split_part("mapping"."entityId", ':', 1)`)
        .onRef("payment.companyId", "=", "mapping.companyId")
    )
    .leftJoin("invoiceSettlement as settlement", (join) =>
      join
        .onRef("settlement.paymentId", "=", "payment.id")
        .onRef("settlement.companyId", "=", "payment.companyId")
    )
    .leftJoin("externalIntegrationMapping as bill", (join) =>
      join
        .onRef("bill.entityId", "=", "settlement.targetPurchaseInvoiceId")
        .onRef("bill.companyId", "=", "settlement.companyId")
        .on("bill.integration", "=", "ramp")
        .on("bill.entityType", "=", RAMP_BILL_ENTITY)
    )
    .leftJoin("paymentRequest as request", (join) =>
      join
        .onRef("request.paymentId", "=", "payment.id")
        .onRef("request.companyId", "=", "payment.companyId")
    )
    .select([
      "payment.id as paymentRowId",
      "payment.paymentId as readableId",
      "mapping.externalId as rampPaymentId",
      "bill.externalId as billId",
      "request.id as requestId"
    ])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", "payment")
    .where("payment.status", "=", "Posted")
    .where("payment.createdAt", ">=", lookbackStart())
    .execute();

  const byPayment = new Map<string, RecordedPayment>();
  for (const row of rows) {
    if (!row.rampPaymentId) continue;
    const payment = byPayment.get(row.rampPaymentId) ?? {
      paymentRowId: row.paymentRowId,
      readableId: row.readableId,
      rampPaymentId: row.rampPaymentId,
      billIds: [],
      requestIds: []
    };
    if (row.billId && !payment.billIds.includes(row.billId))
      payment.billIds.push(row.billId);
    if (row.requestId && !payment.requestIds.includes(row.requestId))
      payment.requestIds.push(row.requestId);
    byPayment.set(row.rampPaymentId, payment);
  }
  return [...byPayment.values()].filter(
    (payment) =>
      !standing.covers(payment.rampPaymentId, [
        ...payment.billIds,
        ...payment.requestIds
      ])
  );
}

/**
 * A bill as Ramp holds it now, or null when Ramp no longer has it.
 *
 * @throws a ZodError when Ramp's answer is not a bill, and what the read throws
 * otherwise.
 */
export async function readRampBill(
  ramp: RampClient,
  billId: string
): Promise<RampBill | null> {
  try {
    return await ramp.getBill(billId);
  } catch (error) {
    if (error instanceof RampApiError && error.status === 404) return null;
    throw error;
  }
}

async function readPaidBills(
  ramp: RampClient,
  payment: RecordedPayment
): Promise<RampBill[]> {
  const bills: RampBill[] = [];
  for (const billId of payment.billIds) {
    const bill = await readRampBill(ramp, billId);
    if (bill) bills.push(bill);
  }
  for (const requestId of payment.requestIds) {
    for await (const page of ramp.listBills({ remote_id: requestId })) {
      bills.push(...page);
    }
  }
  return bills;
}

/** Marks a payment Carbon voided because Ramp took it back. */
const REVERSED_IN_RAMP = { reversedInRamp: true };

async function markReversed(
  ctx: RampSyncContext,
  rampPaymentIds: string[]
): Promise<void> {
  if (rampPaymentIds.length === 0) return;
  await ctx.db
    .updateTable("externalIntegrationMapping")
    .set({ metadata: JSON.stringify(REVERSED_IN_RAMP) })
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "payment")
    .where("externalId", "in", rampPaymentIds)
    .execute();
}

/**
 * Void the Carbon payments Ramp took back (a returned transfer, a cancelled
 * check), which reopens their invoices. Only a payment the paid listing did
 * not show in full is asked about, one read per bill it settled.
 *
 * The mapping stays: when Ramp pays with the same payment id again, the
 * payment is drafted and posted again on the same row.
 */
async function voidReversedRampPayments(
  ctx: RampSyncContext,
  ramp: RampClient,
  standing: StandingPayments
): Promise<{ voided: string[]; failed: FailItem[] }> {
  const voided: string[] = [];
  const failed: FailItem[] = [];
  const reversed: RecordedPayment[] = [];
  for (const payment of await loadRecordedPayments(ctx, standing)) {
    const { rampPaymentId } = payment;
    const verdict = paymentVerdict(
      await readPaidBills(ramp, payment),
      rampPaymentId
    );
    if (verdict === "stands") continue;
    if (verdict === "partly-reversed") {
      failed.push({
        id: rampPaymentId,
        message: `Ramp took back part of ${payment.readableId}, which paid several bills. Void it in Carbon and record what was paid.`
      });
      continue;
    }
    reversed.push(payment);
  }
  // Marked before the void: a run that stops between the two would otherwise
  // leave a void that reads as a person's, and the payment never came back.
  await markReversed(
    ctx,
    reversed.map((payment) => payment.rampPaymentId)
  );
  for (const payment of reversed) {
    const { rampPaymentId } = payment;
    const outcome = await posting(
      "post-payment",
      {
        client: ctx.client,
        db: ctx.db,
        companyId: ctx.companyId,
        userId: "system"
      },
      { type: "void", paymentId: payment.paymentRowId }
    );
    if (outcome.error) {
      failed.push({
        id: rampPaymentId,
        message: `Ramp took back this payment, and Carbon could not void ${payment.readableId}: ${outcome.error.message}`
      });
      continue;
    }
    voided.push(rampPaymentId);
  }
  return { voided, failed };
}

/**
 * Ramp payments a person voided in Carbon. The listing shows them as paid for
 * as long as they are recent, and recording them again would undo the void.
 */
async function findPaymentsVoidedByHand(
  ctx: RampSyncContext,
  rampPaymentIds: string[]
): Promise<Map<string, string>> {
  if (rampPaymentIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("payment", (join) =>
      join
        .on("payment.id", "=", sql`split_part("mapping"."entityId", ':', 1)`)
        .onRef("payment.companyId", "=", "mapping.companyId")
    )
    .select(["mapping.externalId", "payment.paymentId"])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", "payment")
    .where("mapping.externalId", "in", [...new Set(rampPaymentIds)])
    .where("payment.status", "=", "Voided")
    .where(
      sql<boolean>`COALESCE("mapping"."metadata"->>'reversedInRamp', 'false') <> 'true'`
    )
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.externalId ? [[row.externalId, row.paymentId] as const] : []
    )
  );
}

/** Forget an earlier reversal once Ramp's payment is recorded again. */
async function clearReversedMark(
  ctx: RampSyncContext,
  rampPaymentIds: string[]
): Promise<void> {
  if (rampPaymentIds.length === 0) return;
  await ctx.db
    .updateTable("externalIntegrationMapping")
    .set({ metadata: null })
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "payment")
    .where("externalId", "in", rampPaymentIds)
    .where(sql<boolean>`"metadata"->>'reversedInRamp' = 'true'`)
    .execute();
}

/** What is left of a payments run's bills once Ramp's reversals are settled. */
type SettledPaidBills = {
  /** The bills whose payments the run records. */
  pending: RampBill[];
  failed: FailItem[];
  /** Bills paid outside Ramp that wait for a person, by Ramp payment. */
  unbooked: FailItem[];
  /** Ramp payments voided in Carbon because Ramp took them back. */
  reversed: string[];
  /** Ramp payments made outside Ramp that are in Carbon by now. */
  settledOutside: string[];
};

/**
 * The paid-bill listing of one payments run. An install that reads every paid
 * bill (`readsEveryPaidBill`) keeps only the bills Carbon knows, and settles
 * Ramp's reversals and the bills paid outside Ramp before the run records the
 * rest. Any other install reads the bills Ramp holds as synced, as it always
 * did.
 */
export function readPaidRampBills(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined
) {
  const everyPaidBill = readsEveryPaidBill(ctx.metadata);
  const standing = new StandingPayments();
  return {
    /** Each page's bills in scope that the run looks at. */
    async *pages(): AsyncGenerator<RampBill[]> {
      const query = paidBillQuery(ctx.metadata);
      // Any other install lists bills as it always did: one Ramp sends in
      // another form still records its payment.
      const listing = everyPaidBill
        ? ramp.listBills(query)
        : (ramp.listProviderBills(query) as AsyncGenerator<RampBill[]>);
      for await (const page of listing) {
        const inScope = page.filter((bill) =>
          isRampEntityInScope(entityId, bill.entity_id)
        );
        const bills = everyPaidBill
          ? await keepKnownBills(ctx, inScope)
          : inScope;
        for (const bill of bills) standing.add(bill);
        yield bills;
      }
    },

    /**
     * Take out of the paid bills the ones the run must not record, after every
     * page is read: one Ramp payment can pay bills on different pages.
     */
    async settle(paid: RampBill[]): Promise<SettledPaidBills> {
      const paidOutside = everyPaidBill ? paid.filter(isPaidOutsideRamp) : [];
      const outside = await sortBillsPaidOutsideRamp(ctx, paidOutside);
      const settled: SettledPaidBills = {
        pending: paid.filter((bill) => !paidOutside.includes(bill)),
        failed: [],
        unbooked: outside.open,
        reversed: [],
        settledOutside: outside.settled
      };
      if (!everyPaidBill) return settled;

      // Before recording: a replacement payment settles an invoice only once
      // the payment it replaces is off it.
      const reversal = await voidReversedRampPayments(ctx, ramp, standing);
      settled.failed.push(...reversal.failed);
      settled.reversed.push(...reversal.voided);
      const voidedByHand = await findPaymentsVoidedByHand(
        ctx,
        settled.pending.flatMap((bill) =>
          bill.payment?.id ? [bill.payment.id] : []
        )
      );
      for (const [id, readableId] of voidedByHand) {
        settled.failed.push({
          id,
          message: `Ramp shows this bill as paid, but its payment ${readableId} was voided in Carbon. Record the payment again in Carbon if the void was a mistake.`
        });
      }
      const held = new Set([
        ...voidedByHand.keys(),
        ...reversal.failed.map((item) => item.id)
      ]);
      settled.pending = settled.pending.filter(
        (bill) => !held.has(bill.payment?.id ?? "")
      );
      return settled;
    },

    /** Call once the run has recorded these Ramp payments. */
    async recorded(rampPaymentIds: string[]): Promise<void> {
      if (everyPaidBill) await clearReversedMark(ctx, rampPaymentIds);
    }
  };
}
