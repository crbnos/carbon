// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { posting } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  type PaymentRequestRow,
  settlePaymentRequest
} from "@carbon/database/payment-requests";
import { round } from "@carbon/database/precision";
import {
  type NormalizedPayment,
  upsertLocalPaymentDraft
} from "@carbon/ee/accounting";
import {
  isUnconfirmedRampBillLink,
  type RampBill,
  type RampBillPayment
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Kysely, sql } from "kysely";

const logger = getLogger("jobs", "ramp-sync");

type PaymentStatus = Database["public"]["Enums"]["paymentStatus"];

type StageResult = {
  paymentRowId: string;
  postAction: "post" | "none";
};

type SyncItem = { id: string; referenceId: string; deepLinkUrl?: string };
type FailItem = { id: string; message: string };
type NormalizedAmount =
  | { ok: true; value: number }
  | { ok: false; error: string };

/** The account a card-paid bill is paid from, or why there is none. */
export type RampCardPaymentAccount = { accountId: string } | { error: string };

export type RampBillPaymentDependencies = {
  companyId: string;
  baseCurrency: string;
  /** Pays a bank-rail bill; null when the integration names none. */
  statementBankAccountId: string | null;
  card: RampCardPaymentAccount;
  db: Kysely<KyselyDatabase>;
  client: SupabaseClient<Database>;
  getMappedInvoiceId: (billRemoteId: string) => Promise<string | null>;
  normalizeAmount: (
    value: unknown,
    currencyCode: string,
    label: string
  ) => Promise<NormalizedAmount>;
  getExchangeRate: (currencyCode: string) => Promise<number>;
  /** The day a paid bill's payment is booked on (`rampBillPaymentDay`). */
  paymentDay: (
    bill: Pick<RampBill, "paid_at">,
    payment: RampBillPayment
  ) => string | undefined;
  invoiceDeepLinkUrl: (invoiceRowId: string) => string;
  purchaseOrderDeepLinkUrl: (purchaseOrderId: string) => string;
};

// ApiBillPayment.payment_method in Ramp's OpenAPI contract (2026-09-11).
const CARD_PAYMENT_METHODS = new Set([
  "CARD",
  "ONE_TIME_CARD",
  "ONE_TIME_CARD_DELIVERY",
  "AUTOMATIC_CARD_PAYMENT"
]);
const BANK_PAYMENT_METHODS = new Set([
  "ACH",
  "CHECK",
  "DIRECT_DEBIT",
  "DOMESTIC_WIRE",
  "FED_NOW",
  "INTERNATIONAL",
  "LOCAL_BANK_TRANSFER",
  "RTP",
  "SWIFT"
]);

/**
 * How a Ramp bill payment is handled: a card payment posts from the card
 * liability account, a verified bank rail from the statement bank account, and
 * anything else fails rather than guessing an offset account.
 */
export function rampBillPaymentRoute(
  method: string | null | undefined
): "card" | "bank" | "unsupported" {
  if (CARD_PAYMENT_METHODS.has(method ?? "")) return "card";
  if (BANK_PAYMENT_METHODS.has(method ?? "")) return "bank";
  return "unsupported";
}

export async function ensureRampPaymentPosted(deps: {
  stage: () => Promise<StageResult>;
  post: (paymentRowId: string) => Promise<{ error: boolean; message?: string }>;
  readStatus: (paymentRowId: string) => Promise<PaymentStatus | null>;
}): Promise<{ paymentRowId: string }> {
  const staged = await deps.stage();
  let postError: string | undefined;
  if (staged.postAction === "post") {
    const posted = await deps.post(staged.paymentRowId);
    if (posted.error) postError = posted.message ?? "Payment posting failed";
  }

  const status = await deps.readStatus(staged.paymentRowId);
  if (status !== "Posted") {
    throw new Error(
      postError ??
        `Payment ${staged.paymentRowId} is ${status ?? "missing"}, not Posted`
    );
  }
  return { paymentRowId: staged.paymentRowId };
}

export type RampPaymentDraft = {
  companyId: string;
  actorId: string;
  bankAccount: string;
  paymentMappingId: string;
  /** A card-paid bill's Ramp transactions, claimed for this payment so the
   *  card charge sync books none of them a second time. */
  cardTransactionIds?: string[];
  /** Exact memo used by the pre-Task-9 non-atomic writer, for safe migration. */
  legacyMemo?: string;
  normalized: NormalizedPayment;
  /** The invoice a payment request's bill pays (see `upsertLocalPaymentDraft`). */
  localDocumentIds?: ReadonlyMap<string, string>;
};

export function assertNoLegacyUntrackedPayment(
  hasMapping: boolean,
  legacyPaymentId: string | null
): void {
  if (!hasMapping && legacyPaymentId) {
    throw new Error(
      `Untracked legacy Ramp payment ${legacyPaymentId} requires operator reconciliation before retry`
    );
  }
}

export function preserveStagedPaymentExchangeRate(
  requestedRate: number | null,
  stagedRate: number | null | undefined
): number | null {
  return stagedRate === undefined || stagedRate === null
    ? requestedRate
    : stagedRate;
}

/** Atomically stage the Draft, settlement FX snapshots, and payment mapping. */
export async function stageRampPaymentDraft(
  db: Kysely<KyselyDatabase>,
  args: RampPaymentDraft
): Promise<StageResult> {
  return db.transaction().execute(async (tx) => {
    const mapping = await tx
      .selectFrom("externalIntegrationMapping")
      .select("entityId")
      .where("integration", "=", "ramp")
      .where("entityType", "=", "payment")
      .where("externalId", "=", args.paymentMappingId)
      .where("companyId", "=", args.companyId)
      .executeTakeFirst();
    if (args.legacyMemo) {
      const legacyPayment = mapping
        ? null
        : await tx
            .selectFrom("payment")
            .select("id")
            .where("companyId", "=", args.companyId)
            .where("memo", "=", args.legacyMemo)
            .executeTakeFirst();
      assertNoLegacyUntrackedPayment(
        Boolean(mapping),
        legacyPayment?.id ?? null
      );
    }

    const existingPayment = mapping?.entityId
      ? await tx
          .selectFrom("payment")
          .select("exchangeRate")
          .where("id", "=", mapping.entityId.split(":")[0]!)
          .where("companyId", "=", args.companyId)
          .executeTakeFirst()
      : null;
    const normalized = {
      ...args.normalized,
      exchangeRate: preserveStagedPaymentExchangeRate(
        args.normalized.exchangeRate,
        existingPayment?.exchangeRate
      )
    };

    const result = await upsertLocalPaymentDraft(tx, {
      providerId: "ramp",
      companyId: args.companyId,
      actorId: args.actorId,
      bankAccount: args.bankAccount,
      paymentMappingId: args.paymentMappingId,
      normalized,
      localDocumentIds: args.localDocumentIds,
      getNextReadableId: async () => {
        const sequence = await sql<{ get_next_sequence: string }>`
          SELECT get_next_sequence('payment', ${args.companyId}) as get_next_sequence
        `.execute(tx);
        return (
          sequence.rows[0]?.get_next_sequence ??
          `PAY-${args.normalized.paymentRemoteId.slice(0, 8)}`
        );
      }
    });
    if (result.postAction === "void") {
      throw new Error("Ramp settlement unexpectedly requested a void");
    }
    if (args.cardTransactionIds?.length) {
      await claimCardTransactions(tx, {
        companyId: args.companyId,
        actorId: args.actorId,
        paymentRowId: result.paymentRowId,
        transactionIds: args.cardTransactionIds
      });
    }
    return {
      paymentRowId: result.paymentRowId,
      postAction: result.postAction
    };
  });
}

/**
 * The claim mapping: a Ramp card transaction that paid a bill, to its payment.
 * A mapping's entity is unique per type, and one payment can claim several
 * transactions, so the entity id is `<payment id>:<transaction id>`.
 */
export const CARD_BILL_PAYMENT_ENTITY = "cardBillPayment";

/** The payment a card-bill-payment claim's entity id names. */
export function claimedPaymentId(entityId: string): string {
  return entityId.split(":")[0]!;
}

/**
 * Claims a card-paid bill's Ramp transactions for its payment, in the staging
 * transaction. A transaction already booked as a live charge is refused: the
 * card would be credited twice. Voiding or deleting the charge is the
 * person's call, so the error names it; the next sync then proceeds.
 */
export async function claimCardTransactions(
  tx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    actorId: string;
    paymentRowId: string;
    transactionIds: string[];
  }
): Promise<void> {
  const { companyId, paymentRowId, transactionIds } = args;
  const charges = await tx
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("charge", (join) =>
      join
        .onRef("charge.id", "=", "mapping.entityId")
        .onRef("charge.companyId", "=", "mapping.companyId")
    )
    .select(["mapping.externalId", "charge.chargeId", "charge.status"])
    .where("mapping.companyId", "=", companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", "charge")
    .where("mapping.externalId", "in", transactionIds)
    .where("charge.status", "!=", "Voided")
    .execute();
  const charge = charges[0];
  if (charge) {
    throw new Error(
      `Ramp transaction ${charge.externalId} is already booked as ${charge.status} charge ${charge.chargeId}. ${
        charge.status === "Draft" ? "Delete" : "Void"
      } that charge, then sync again: the bill payment books the card instead.`
    );
  }

  await tx
    .insertInto("externalIntegrationMapping")
    .values(
      transactionIds.map((externalId) => ({
        entityType: CARD_BILL_PAYMENT_ENTITY,
        entityId: `${paymentRowId}:${externalId}`,
        integration: "ramp",
        externalId,
        companyId,
        createdBy: args.actorId
      }))
    )
    .onConflict((oc) =>
      oc
        .columns(["integration", "externalId", "entityType", "companyId"])
        .where("allowDuplicateExternalId", "=", false)
        .doNothing()
    )
    .execute();
  const claims = await tx
    .selectFrom("externalIntegrationMapping")
    .select(["externalId", "entityId"])
    .where("companyId", "=", companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", CARD_BILL_PAYMENT_ENTITY)
    .where("externalId", "in", transactionIds)
    .execute();
  const other = claims.find(
    (claim) => claimedPaymentId(claim.entityId) !== paymentRowId
  );
  if (other) {
    throw new Error(
      `Ramp transaction ${other.externalId} already paid another bill payment`
    );
  }
}

/** Stage/resume, invoke posting, then observe the tenant-scoped final state. */
export async function createOrResumeRampPayment(
  db: Kysely<KyselyDatabase>,
  client: SupabaseClient<Database>,
  args: RampPaymentDraft
): Promise<{ paymentRowId: string }> {
  return ensureRampPaymentPosted({
    stage: () => stageRampPaymentDraft(db, args),
    post: async (paymentRowId) => {
      const response = await posting(
        "post-payment",
        { client, db, companyId: args.companyId, userId: args.actorId },
        {
          type: "post",
          paymentId: paymentRowId
        }
      );
      return {
        error: Boolean(response.error),
        message: response.error?.message
      };
    },
    readStatus: async (paymentRowId) => {
      const payment = await client
        .from("payment")
        .select("status")
        .eq("id", paymentRowId)
        .eq("companyId", args.companyId)
        .maybeSingle();
      if (payment.error) throw payment.error;
      return payment.data?.status ?? null;
    }
  });
}

/**
 * The day Ramp paid a bill: the day it started the payment (`effective_date`,
 * else `payment_date`), or, given `completion`, the business day in the
 * company's time zone on which a bank payment completed (the bill's
 * `paid_at`). A card-paid bill keeps the start day: Ramp marks it paid when it
 * matches a charge, which can be days after the charge the other ledger
 * holds. A `paid_at` that is missing or not an instant leaves the start day.
 */
export function rampBillPaymentDay(
  payment: Pick<
    RampBillPayment,
    "effective_date" | "payment_date" | "payment_method"
  >,
  completion?: { paidAt: string | null | undefined; timeZone: string }
): string | undefined {
  const started = (payment.effective_date ?? payment.payment_date)?.slice(
    0,
    10
  );
  if (!completion?.paidAt) return started;
  if (rampBillPaymentRoute(payment.payment_method) !== "bank") return started;
  try {
    return datetime
      .businessDay(completion.paidAt, completion.timeZone)
      .toString();
  } catch (error) {
    logger.warning("Ramp sent a paid_at that is not an instant", {
      paidAt: completion.paidAt,
      error
    });
    return started;
  }
}

/**
 * The date a Ramp bill payment posts on. A payment cannot predate the invoice
 * it settles, and a Ramp bill whose own date was refused posts in Carbon on
 * the day it syncs, which can be after Ramp paid it. So it is the later of the
 * two, and a retry sends the same date.
 */
export function rampPaymentDate(
  paidDate: string | null | undefined,
  invoicePostingDate: string | null
): string | null {
  if (!paidDate) return null;
  return invoicePostingDate && invoicePostingDate > paidDate
    ? invoicePostingDate
    : paidDate;
}

/** A thrown Error, or a database/PostgREST error object, as text. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** The account a Ramp bill payment comes out of, and its card transactions. */
export function resolvePaymentSource(
  deps: Pick<RampBillPaymentDependencies, "card" | "statementBankAccountId">,
  payment: RampBillPayment
): { bankAccount: string; cardTransactionIds: string[] } | { error: string } {
  const method = payment.payment_method ?? "";
  const route = rampBillPaymentRoute(method);
  if (route === "unsupported") {
    return {
      error: `Unsupported Ramp bill payment method: ${method || "missing"}`
    };
  }
  if (route === "card") {
    if ("error" in deps.card) return { error: deps.card.error };
    const cardTransactionIds = [
      ...new Set(payment.details?.transaction_ids ?? [])
    ];
    if (cardTransactionIds.length === 0) {
      return {
        error: "Ramp has matched no card transaction to this bill payment"
      };
    }
    return { bankAccount: deps.card.accountId, cardTransactionIds };
  }
  if (!deps.statementBankAccountId) {
    return {
      error: "Set the Ramp bank account to sync bank-paid bills"
    };
  }
  return { bankAccount: deps.statementBankAccountId, cardTransactionIds: [] };
}

/**
 * Stage a deposit request's payment: a Draft supplier prepayment on the
 * request's purchase order (`payment.purchaseOrderId`), keyed by the Ramp
 * payment's mapping so a retry resumes it. post-payment then books it on the
 * supplier prepayment account.
 */
export async function stageRampPrepaymentDraft(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    actorId: string;
    bankAccount: string;
    paymentMappingId: string;
    cardTransactionIds: string[];
    purchaseOrderId: string;
    supplierId: string;
    amount: number;
    currencyCode: string;
    exchangeRate: number;
    paymentDate: string;
    reference: string;
  }
): Promise<StageResult> {
  return db.transaction().execute(async (tx) => {
    const mapped = await tx
      .selectFrom("externalIntegrationMapping as m")
      .innerJoin("payment as p", (join) =>
        join
          .onRef("p.id", "=", "m.entityId")
          .onRef("p.companyId", "=", "m.companyId")
      )
      .select(["p.id", "p.status"])
      .where("m.integration", "=", "ramp")
      .where("m.entityType", "=", "payment")
      .where("m.externalId", "=", args.paymentMappingId)
      .where("m.companyId", "=", args.companyId)
      .executeTakeFirst();
    if (mapped) {
      return {
        paymentRowId: mapped.id,
        postAction: mapped.status === "Draft" ? "post" : "none"
      };
    }
    const sequence = await sql<{ id: string }>`
      SELECT get_next_sequence('payment', ${args.companyId}) AS id
    `.execute(tx);
    const inserted = await tx
      .insertInto("payment")
      .values({
        paymentId:
          sequence.rows[0]?.id ?? `PAY-${args.paymentMappingId.slice(0, 8)}`,
        paymentType: "Disbursement",
        paymentDate: args.paymentDate,
        currencyCode: args.currencyCode,
        exchangeRate: args.exchangeRate,
        totalAmount: args.amount,
        bankAccount: args.bankAccount,
        supplierId: args.supplierId,
        purchaseOrderId: args.purchaseOrderId,
        memo: args.reference,
        status: "Draft",
        companyId: args.companyId,
        createdBy: args.actorId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "payment",
        entityId: inserted.id,
        integration: "ramp",
        externalId: args.paymentMappingId,
        companyId: args.companyId,
        createdBy: args.actorId
      })
      .execute();
    if (args.cardTransactionIds.length) {
      await claimCardTransactions(tx, {
        companyId: args.companyId,
        actorId: args.actorId,
        paymentRowId: inserted.id,
        transactionIds: args.cardTransactionIds
      });
    }
    return { paymentRowId: inserted.id, postAction: "post" };
  });
}

/**
 * Sync the Ramp payment of a bill Carbon made from a payment request.
 *
 * An invoice request posts an AP payment settled against its invoice (the
 * open-balance check stays); a deposit request posts a supplier prepayment on
 * its order. Either way `settlePaymentRequest` then sets the request Paid —
 * from Cancelled too, since the cash has left the bank. Carbon records what
 * Ramp paid; a different amount than requested comes back as `warning`.
 */
export async function syncRampRequestPayment(
  deps: RampBillPaymentDependencies,
  bill: RampBill,
  payment: RampBillPayment,
  request: PaymentRequestRow
): Promise<({ ok: SyncItem } | { fail: FailItem }) & { warning?: FailItem }> {
  const paymentRampId = payment.id;
  if (!paymentRampId) {
    return { fail: { id: bill.id, message: "Bill payment has no id" } };
  }
  const source = resolvePaymentSource(deps, payment);
  if ("error" in source) {
    return { fail: { id: paymentRampId, message: source.error } };
  }
  const normalizedAmount = await deps.normalizeAmount(
    payment.amount,
    request.currencyCode,
    "Bill payment amount"
  );
  if (!normalizedAmount.ok) {
    return { fail: { id: paymentRampId, message: normalizedAmount.error } };
  }
  const amount = Math.abs(normalizedAmount.value);
  const paidDate = deps.paymentDay(bill, payment);
  const reference = `Ramp bill payment ${paymentRampId}`;

  try {
    const exchangeRate = await deps.getExchangeRate(request.currencyCode);
    let paymentRowId: string;
    let deepLink: string;
    if (request.purchaseInvoiceId) {
      const invoice = await deps.db
        .selectFrom("purchaseInvoice")
        .select("postingDate")
        .where("id", "=", request.purchaseInvoiceId)
        .where("companyId", "=", deps.companyId)
        .executeTakeFirst();
      const paymentDate = rampPaymentDate(
        paidDate,
        invoice?.postingDate ? String(invoice.postingDate).slice(0, 10) : null
      );
      if (!paymentDate) throw new Error("Bill payment has no usable date");
      ({ paymentRowId } = await createOrResumeRampPayment(
        deps.db,
        deps.client,
        {
          companyId: deps.companyId,
          actorId: "system",
          bankAccount: source.bankAccount,
          paymentMappingId: paymentRampId,
          cardTransactionIds: source.cardTransactionIds,
          localDocumentIds: new Map([[bill.id, request.purchaseInvoiceId]]),
          normalized: {
            family: "ap",
            documentRemoteId: bill.id,
            paymentRemoteId: paymentRampId,
            amount,
            currencyCode: request.currencyCode,
            exchangeRate,
            paidDate: paymentDate,
            reference,
            status: "settled"
          }
        }
      ));
      deepLink = deps.invoiceDeepLinkUrl(request.purchaseInvoiceId);
    } else {
      const order = await deps.db
        .selectFrom("purchaseOrder")
        .select("supplierId")
        .where("id", "=", request.purchaseOrderId!)
        .where("companyId", "=", deps.companyId)
        .executeTakeFirst();
      if (!order?.supplierId)
        throw new Error("The request's purchase order no longer exists");
      if (!paidDate) throw new Error("Bill payment has no usable date");
      ({ paymentRowId } = await ensureRampPaymentPosted({
        stage: () =>
          stageRampPrepaymentDraft(deps.db, {
            companyId: deps.companyId,
            actorId: "system",
            bankAccount: source.bankAccount,
            paymentMappingId: paymentRampId,
            cardTransactionIds: source.cardTransactionIds,
            purchaseOrderId: request.purchaseOrderId!,
            supplierId: order.supplierId,
            amount,
            currencyCode: request.currencyCode,
            exchangeRate,
            paymentDate: paidDate,
            reference
          }),
        post: async (id) => {
          const response = await posting(
            "post-payment",
            {
              client: deps.client,
              db: deps.db,
              companyId: deps.companyId,
              userId: "system"
            },
            { type: "post", paymentId: id }
          );
          return {
            error: Boolean(response.error),
            message: response.error?.message
          };
        },
        readStatus: async (id) => {
          const row = await deps.db
            .selectFrom("payment")
            .select("status")
            .where("id", "=", id)
            .where("companyId", "=", deps.companyId)
            .executeTakeFirst();
          return row?.status ?? null;
        }
      }));
      deepLink = deps.purchaseOrderDeepLinkUrl(request.purchaseOrderId!);
    }

    // The one writer of Paid. A repeated sync finds it Paid by this payment.
    await deps.db.transaction().execute((tx) =>
      settlePaymentRequest(tx, {
        companyId: deps.companyId,
        userId: "system",
        requestId: request.id,
        paymentId: paymentRowId
      })
    );

    const requested = Number(request.amount ?? 0);
    return {
      ok: {
        id: paymentRampId,
        referenceId: paymentRowId,
        deepLinkUrl: deepLink
      },
      ...(Math.abs(requested - amount) > 0.005
        ? {
            warning: {
              id: request.id,
              message: `Ramp paid ${amount} ${request.currencyCode} on a request for ${requested}. Carbon recorded what Ramp paid.`
            }
          }
        : {})
    };
  } catch (error) {
    return { fail: { id: paymentRampId, message: errorMessage(error) } };
  }
}

/** What a page of Ramp bill payments already has in Carbon. */
export type RampBillPaymentPageState = {
  /** Ramp payment id → its Carbon payment, when that payment is Posted. */
  postedPaymentIds: Map<string, string>;
  /** Ramp bill id → the Carbon invoice the bill synced to. */
  invoiceIds: Map<string, string>;
  /** Ramp bills linked by hand that the bill sync has not accepted. */
  unconfirmedBillIds: Set<string>;
};

/**
 * Reads a page's mappings and posted payments in two queries, so a payment
 * that already synced costs no transaction. A page is at most Ramp's page
 * size, so both id lists are bounded.
 */
export async function loadRampBillPaymentPageState(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  page: { billIds: string[]; paymentIds: string[] }
): Promise<RampBillPaymentPageState> {
  const billIds = [...new Set(page.billIds)];
  const paymentIds = [...new Set(page.paymentIds)];
  if (billIds.length === 0 && paymentIds.length === 0) {
    return {
      postedPaymentIds: new Map(),
      invoiceIds: new Map(),
      unconfirmedBillIds: new Set()
    };
  }

  const mappings = await db
    .selectFrom("externalIntegrationMapping")
    .select(["entityType", "entityId", "externalId", "metadata"])
    .where("integration", "=", "ramp")
    .where("companyId", "=", companyId)
    .where((eb) =>
      eb.or([
        ...(paymentIds.length
          ? [
              eb.and([
                eb("entityType", "=", "payment"),
                eb("externalId", "in", paymentIds)
              ])
            ]
          : []),
        ...(billIds.length
          ? [
              eb.and([
                eb("entityType", "=", "bill"),
                eb("externalId", "in", billIds)
              ])
            ]
          : [])
      ])
    )
    .execute();

  const { paymentRowByRampId, ...bills } = sortRampPaymentMappings(mappings);
  const state: RampBillPaymentPageState = {
    postedPaymentIds: new Map(),
    ...bills
  };
  if (paymentRowByRampId.size === 0) return state;

  const posted = await db
    .selectFrom("payment")
    .select("id")
    .where("id", "in", [...new Set(paymentRowByRampId.values())])
    .where("companyId", "=", companyId)
    .where("status", "=", "Posted")
    .execute();
  const postedIds = new Set(posted.map((row) => row.id));
  for (const [rampId, paymentRowId] of paymentRowByRampId) {
    if (postedIds.has(paymentRowId)) {
      state.postedPaymentIds.set(rampId, paymentRowId);
    }
  }
  return state;
}

/**
 * A page's Ramp mappings, sorted: a bill the bill sync accepted names its
 * invoice, a bill linked by hand is unconfirmed, and a payment names its
 * Carbon payment row (an entity id may carry a `:suffix` after it).
 */
export function sortRampPaymentMappings(
  mappings: {
    entityType: string;
    entityId: string;
    externalId: string | null;
    metadata: unknown;
  }[]
): Omit<RampBillPaymentPageState, "postedPaymentIds"> & {
  /** Ramp payment id → the Carbon payment row it staged. */
  paymentRowByRampId: Map<string, string>;
} {
  const sorted = {
    invoiceIds: new Map<string, string>(),
    unconfirmedBillIds: new Set<string>(),
    paymentRowByRampId: new Map<string, string>()
  };
  for (const mapping of mappings) {
    if (!mapping.externalId) continue;
    if (mapping.entityType === "bill") {
      if (isUnconfirmedRampBillLink(mapping.metadata)) {
        sorted.unconfirmedBillIds.add(mapping.externalId);
      } else {
        sorted.invoiceIds.set(mapping.externalId, mapping.entityId);
      }
    } else {
      sorted.paymentRowByRampId.set(
        mapping.externalId,
        mapping.entityId.split(":")[0]!
      );
    }
  }
  return sorted;
}

/**
 * The confirm item for a Ramp bill payment Carbon has already finished, or
 * null when it still has work to do. A plain bill payment is finished once it
 * is Posted. A request's payment is finished only once the request is Paid by
 * it: posting comes before `settlePaymentRequest`, so a run that stopped
 * between the two must run again.
 */
export function finishedRampBillPayment(
  deps: Pick<
    RampBillPaymentDependencies,
    "invoiceDeepLinkUrl" | "purchaseOrderDeepLinkUrl"
  >,
  args: {
    paymentRampId: string | null | undefined;
    postedPaymentId: string | undefined;
    invoiceId: string | undefined;
    request: PaymentRequestRow | undefined;
  }
): SyncItem | null {
  const { paymentRampId, postedPaymentId, request } = args;
  if (!paymentRampId || !postedPaymentId) return null;
  if (request) {
    if (request.status !== "Paid" || request.paymentId !== postedPaymentId) {
      return null;
    }
    return {
      id: paymentRampId,
      referenceId: postedPaymentId,
      deepLinkUrl: request.purchaseInvoiceId
        ? deps.invoiceDeepLinkUrl(request.purchaseInvoiceId)
        : deps.purchaseOrderDeepLinkUrl(request.purchaseOrderId!)
    };
  }
  if (!args.invoiceId) return null;
  return {
    id: paymentRampId,
    referenceId: postedPaymentId,
    deepLinkUrl: deps.invoiceDeepLinkUrl(args.invoiceId)
  };
}

/** Sync one Ramp bill payment through the resumable payment stager. */
export async function syncRampBillPayment(
  deps: RampBillPaymentDependencies,
  bill: RampBill,
  payment: RampBillPayment
): Promise<{ ok: SyncItem } | { skip: SyncItem } | { fail: FailItem }> {
  const paymentRampId = payment.id;
  if (!paymentRampId) {
    return { fail: { id: bill.id, message: "Bill payment has no id" } };
  }

  const source = resolvePaymentSource(deps, payment);
  if ("error" in source) {
    return { fail: { id: paymentRampId, message: source.error } };
  }
  const { bankAccount, cardTransactionIds } = source;

  const invoiceId = await deps.getMappedInvoiceId(bill.id);
  if (!invoiceId) {
    return {
      fail: {
        id: paymentRampId,
        message: "Bill was never synced to Carbon — sync the bill first"
      }
    };
  }

  const invoice = await deps.client
    .from("purchaseInvoice")
    .select("id, currencyCode, exchangeRate, postingDate")
    .eq("id", invoiceId)
    .eq("companyId", deps.companyId)
    .maybeSingle();
  if (invoice.error) {
    return { fail: { id: paymentRampId, message: invoice.error.message } };
  }
  if (!invoice.data) {
    return {
      fail: {
        id: paymentRampId,
        message: "The bill's Carbon invoice no longer exists"
      }
    };
  }

  const currencyCode =
    invoice.data.currencyCode ?? bill.currency_code ?? deps.baseCurrency;
  const normalizedAmount = await deps.normalizeAmount(
    payment.amount,
    currencyCode,
    "Bill payment amount"
  );
  if (!normalizedAmount.ok) {
    return { fail: { id: paymentRampId, message: normalizedAmount.error } };
  }
  const paidDate = deps.paymentDay(bill, payment);
  const paymentDate = rampPaymentDate(
    paidDate,
    invoice.data.postingDate?.slice(0, 10) ?? null
  );
  if (!paymentDate) {
    return {
      fail: { id: paymentRampId, message: "Bill payment has no usable date" }
    };
  }
  if (invoice.data.exchangeRate === null) {
    return {
      fail: {
        id: paymentRampId,
        message: "Bill invoice has no authoritative exchange-rate snapshot"
      }
    };
  }

  try {
    const paymentExchangeRate = await deps.getExchangeRate(currencyCode);
    const outcome = await createOrResumeRampPayment(deps.db, deps.client, {
      companyId: deps.companyId,
      actorId: "system",
      bankAccount,
      paymentMappingId: paymentRampId,
      cardTransactionIds,
      legacyMemo: `Ramp bill payment ${paymentRampId}`,
      normalized: {
        family: "ap",
        documentRemoteId: bill.id,
        paymentRemoteId: paymentRampId,
        amount: Math.abs(normalizedAmount.value),
        currencyCode,
        exchangeRate: paymentExchangeRate,
        paidDate: paymentDate,
        reference: `Ramp bill payment ${paymentRampId}`,
        status: "settled"
      }
    });
    return {
      ok: {
        id: paymentRampId,
        referenceId: outcome.paymentRowId,
        deepLinkUrl: deps.invoiceDeepLinkUrl(invoiceId)
      }
    };
  } catch (error) {
    return {
      fail: {
        id: paymentRampId,
        message: error instanceof Error ? error.message : String(error)
      }
    };
  }
}

/** A paid Ramp bill, with the payment request Carbon made it from, if any. */
export type RampPaidBill = { bill: RampBill; request?: PaymentRequestRow };

/**
 * Paid bills grouped by the Ramp payment that paid them, in first-seen order.
 * Ramp pays several bills of one vendor with a single ACH and nests that
 * payment, under one id, on every bill it paid. A bill without a payment id
 * stays alone so its own sync reports it.
 */
export function groupRampBillsByPayment(
  bills: RampPaidBill[]
): RampPaidBill[][] {
  const groups = new Map<string, RampPaidBill[]>();
  for (const paid of bills) {
    const key = paid.bill.payment?.id ?? `bill:${paid.bill.id}`;
    const group = groups.get(key);
    if (group) group.push(paid);
    else groups.set(key, [paid]);
  }
  return [...groups.values()];
}

const sameAmount = (a: number, b: number) => Math.abs(a - b) < 0.005;
// A float sum, back to the decimal it stands for (the posting checks precision).
const sum = (values: number[]) =>
  round(
    values.reduce((total, value) => total + value, 0),
    6
  );

/**
 * How one Ramp payment splits across the bills it paid. Each bill's
 * `payment.amount` is either the whole payment (then each bill is settled at
 * its own total) or that bill's share (then each bill is settled at its
 * share). Any other combination is refused, not guessed.
 */
export function splitRampBatchPayment(
  bills: { billId: string; billAmount: number; paymentAmount: number }[]
):
  | { total: number; settlements: { billId: string; amount: number }[] }
  | { error: string } {
  const billTotal = sum(bills.map((b) => b.billAmount));
  if (bills.every((b) => sameAmount(b.paymentAmount, billTotal))) {
    return {
      total: billTotal,
      settlements: bills.map((b) => ({
        billId: b.billId,
        amount: b.billAmount
      }))
    };
  }
  if (
    bills.every(
      (b) => b.paymentAmount > 0 && b.paymentAmount < b.billAmount + 0.005
    )
  ) {
    return {
      total: sum(bills.map((b) => b.paymentAmount)),
      settlements: bills.map((b) => ({
        billId: b.billId,
        amount: b.paymentAmount
      }))
    };
  }
  return {
    error: `Ramp payment of ${bills.map((b) => b.paymentAmount).join(", ")} pays ${bills.length} bills totalling ${billTotal}; it matches neither their sum nor each bill's share`
  };
}

/**
 * Why one Ramp payment of several bills cannot be one Carbon payment, or null.
 * A deposit request cannot share an AP payment, every bill needs its invoice,
 * and no two bills may settle one invoice.
 */
export function rampBatchPaymentRefusal(
  bills: (RampPaidBill & { invoiceId: string | null })[]
): string | null {
  if (bills.some(({ request }) => request && !request.purchaseInvoiceId)) {
    return "Ramp paid a deposit request in the same payment as other bills; Carbon cannot record a prepayment and bill payments as one payment";
  }
  const unmapped = bills.find(({ invoiceId }) => !invoiceId);
  if (unmapped) {
    return `Bill ${unmapped.bill.invoice_number ?? unmapped.bill.id} was never synced to Carbon — sync the bill first`;
  }
  const invoices = new Set(bills.map(({ invoiceId }) => invoiceId));
  if (invoices.size !== new Set(bills.map(({ bill }) => bill.id)).size) {
    return "Two bills in this Ramp payment map to one Carbon invoice";
  }
  return null;
}

/**
 * Sync one Ramp payment that paid several bills: one Carbon payment, one
 * settlement per bill, staged and posted under the Ramp payment id like a
 * single-bill payment, so a retry resumes it. Invoice requests among the bills
 * are set Paid by it. A deposit request cannot share an AP payment, so a batch
 * holding one is refused.
 */
export async function syncRampBatchPayment(
  deps: RampBillPaymentDependencies,
  group: RampPaidBill[]
): Promise<
  ({ ok: SyncItem } | { fail: FailItem }) & { warnings?: FailItem[] }
> {
  const payment = group[0]!.bill.payment!;
  const paymentRampId = payment.id!;
  const fail = (message: string) => ({
    fail: { id: paymentRampId, message }
  });

  const cardTransactionIds = group.flatMap(
    ({ bill }) => bill.payment?.details?.transaction_ids ?? []
  );
  const source = resolvePaymentSource(deps, {
    ...payment,
    details: { transaction_ids: cardTransactionIds }
  });
  if ("error" in source) return fail(source.error);

  const mapped = await Promise.all(
    group.map(async (paid) => ({
      ...paid,
      invoiceId:
        paid.request?.purchaseInvoiceId ??
        (await deps.getMappedInvoiceId(paid.bill.id))
    }))
  );
  const refusal = rampBatchPaymentRefusal(mapped);
  if (refusal) return fail(refusal);

  const invoiceIdByBill = new Map<string, string>(
    mapped.map(({ bill, invoiceId }) => [bill.id, invoiceId!])
  );
  const invoiceIds = [...new Set(invoiceIdByBill.values())];

  try {
    const invoices = await deps.db
      .selectFrom("purchaseInvoice")
      .select(["id", "currencyCode", "exchangeRate", "postingDate"])
      .where("id", "in", invoiceIds)
      .where("companyId", "=", deps.companyId)
      .execute();
    if (invoices.length !== invoiceIds.length) {
      return fail("A bill's Carbon invoice no longer exists");
    }
    const currencies = new Set(invoices.map((invoice) => invoice.currencyCode));
    if (currencies.size !== 1) {
      return fail("Ramp paid bills in different currencies with one payment");
    }
    if (invoices.some((invoice) => invoice.exchangeRate === null)) {
      return fail("Bill invoice has no authoritative exchange-rate snapshot");
    }
    const currencyCode = invoices[0]!.currencyCode ?? deps.baseCurrency;

    const amounts = await Promise.all(
      group.map(async ({ bill }) => {
        const [billAmount, paymentAmount] = await Promise.all([
          deps.normalizeAmount(bill.amount, currencyCode, "Bill total"),
          deps.normalizeAmount(
            bill.payment?.amount,
            currencyCode,
            "Bill payment amount"
          )
        ]);
        return { billId: bill.id, billAmount, paymentAmount };
      })
    );
    const parsed: Parameters<typeof splitRampBatchPayment>[0] = [];
    for (const { billId, billAmount, paymentAmount } of amounts) {
      if (!billAmount.ok) return fail(billAmount.error);
      if (!paymentAmount.ok) return fail(paymentAmount.error);
      parsed.push({
        billId,
        billAmount: Math.abs(billAmount.value),
        paymentAmount: Math.abs(paymentAmount.value)
      });
    }
    const split = splitRampBatchPayment(parsed);
    if ("error" in split) return fail(split.error);

    const latestPosting = invoices
      .map((invoice) => invoice.postingDate?.slice(0, 10) ?? "")
      .reduce((a, b) => (a > b ? a : b), "");
    // The bills of one payment share its completion; the latest one stands
    // in should Ramp ever list them apart.
    const paidAt = (bill: RampBill) => {
      const instant = Date.parse(bill.paid_at ?? "");
      return Number.isNaN(instant) ? -Infinity : instant;
    };
    const lastPaid = group
      .map(({ bill }) => bill)
      .reduce((latest, bill) =>
        paidAt(bill) > paidAt(latest) ? bill : latest
      );
    const paymentDate = rampPaymentDate(
      deps.paymentDay(lastPaid, payment),
      latestPosting || null
    );
    if (!paymentDate) return fail("Bill payment has no usable date");

    const reference = `Ramp bill payment ${paymentRampId}`;
    const { paymentRowId } = await createOrResumeRampPayment(
      deps.db,
      deps.client,
      {
        companyId: deps.companyId,
        actorId: "system",
        bankAccount: source.bankAccount,
        paymentMappingId: paymentRampId,
        cardTransactionIds: source.cardTransactionIds,
        legacyMemo: reference,
        localDocumentIds: invoiceIdByBill,
        normalized: {
          family: "ap",
          documentRemoteId: group[0]!.bill.id,
          paymentRemoteId: paymentRampId,
          amount: split.total,
          currencyCode,
          exchangeRate: await deps.getExchangeRate(currencyCode),
          paidDate: paymentDate,
          reference,
          status: "settled",
          linkedDocuments: split.settlements.map((s) => ({
            remoteId: s.billId,
            amount: s.amount
          }))
        }
      }
    );

    // A payment an earlier run posted is left as it is; it must settle them all.
    const settledInvoices = await deps.db
      .selectFrom("invoiceSettlement")
      .select("targetPurchaseInvoiceId")
      .where("paymentId", "=", paymentRowId)
      .where("companyId", "=", deps.companyId)
      .execute();
    const covered = new Set(
      settledInvoices.map((row) => row.targetPurchaseInvoiceId)
    );
    const missing = invoiceIds.filter((id) => !covered.has(id));
    if (missing.length) {
      return fail(
        `Carbon payment ${paymentRowId} for this Ramp payment settles ${invoiceIds.length - missing.length} of its ${invoiceIds.length} bills; reconcile it by hand`
      );
    }

    const requests = group.flatMap(({ bill, request }) =>
      request ? [{ bill, request }] : []
    );
    if (requests.length) {
      await deps.db.transaction().execute(async (tx) => {
        for (const { request } of requests) {
          await settlePaymentRequest(tx, {
            companyId: deps.companyId,
            userId: "system",
            requestId: request.id,
            paymentId: paymentRowId
          });
        }
      });
    }
    const settled = new Map(split.settlements.map((s) => [s.billId, s.amount]));
    const warnings = requests.flatMap(({ bill, request }) => {
      const paid = settled.get(bill.id) ?? 0;
      const requested = Number(request.amount ?? 0);
      return sameAmount(paid, requested)
        ? []
        : [
            {
              id: request.id,
              message: `Ramp paid ${paid} ${currencyCode} on a request for ${requested}. Carbon recorded what Ramp paid.`
            }
          ];
    });

    return {
      ok: {
        id: paymentRampId,
        referenceId: paymentRowId,
        deepLinkUrl: deps.invoiceDeepLinkUrl(
          invoiceIdByBill.get(group[0]!.bill.id)!
        )
      },
      ...(warnings.length ? { warnings } : {})
    };
  } catch (error) {
    return fail(errorMessage(error));
  }
}
