// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  assertExchangeRate,
  calculateSettlementFx,
  toBaseAmount,
  toDocumentAmount
} from "@carbon/database/accounting-currency";
import type { KyselyTx } from "@carbon/database/client";
import { paymentStatus } from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { now as currentTime } from "@internationalized/date";
import { createMappingService } from "./external-mapping";
import { JournalEntrySyncError, type JournalEntrySyncFailure } from "./posting";

/**
 * Family-agnostic payment-application core. Providers normalize their native
 * payment object into a `NormalizedPayment`; `upsertLocalPaymentDraft` writes
 * the Carbon `payment` + `invoiceSettlement` rows as a **Draft** (idempotent by
 * the `payment` external mapping under the composite id). The GL journal and the
 * document-status transitions are NOT written here — the caller (PaymentSyncerBase)
 * invokes the native `post-payment` server function after commit, which owns the
 * journal + status. This is the shared write path AR (invoice → Receipt) and AP
 * (bill → Disbursement) both funnel through: Carbon's `payment`/`invoiceSettlement`
 * tables are already family-symmetric (discriminated by paymentType + party +
 * settlement target), so a bill payment is the exact mirror of an invoice payment.
 */

/**
 * The provider-neutral shape a payment syncer produces from its native payment
 * object. `documentRemoteId` is the settled invoice/bill remote id (single-doc
 * default); `linkedDocuments` carries the fan-out when one provider payment
 * settles several documents (e.g. a QBO BillPayment paying multiple bills).
 */
export type NormalizedPayment = {
  /** Derived from the settled document: invoice → AR, bill → AP. */
  family: "ar" | "ap";
  /** Settled invoice/bill remote id (the single-document default). */
  documentRemoteId: string;
  /** The provider's payment id. */
  paymentRemoteId: string;
  /** Payment amount in the payment currency. */
  amount: number;
  /** Payment currency (falls back to the document currency when absent). */
  currencyCode: string | null;
  /** Foreign per base rate; null means omitted by the provider, resolved from authoritative currencies. */
  exchangeRate: number | null;
  /** YYYY-MM-DD. */
  paidDate: string;
  /** Human/provider reference stored on the payment. */
  reference: string;
  /**
   * settled = record/settle; failed/void = reverse a previously recorded
   * payment. A first-seen failed payment is skipped upstream by shouldSync.
   */
  status: "settled" | "failed" | "void";
  /**
   * Multi-document fan-out. When present and non-empty, one settlement is
   * written per mapped document; otherwise `documentRemoteId`/`amount` are
   * used as the single linked document.
   */
  linkedDocuments?: { remoteId: string; amount: number }[];
  /**
   * The Carbon payment the provider payment was made from, when the provider
   * carries it (a note Carbon wrote). A pull of it links instead of recording
   * the cash a second time.
   */
  carbonPaymentId?: string | null;
};

/**
 * Separator in the outbound push's per-settlement `payment` mapping key
 * (`<paymentId>:<targetDocumentId>` — see PaymentSyncerBase.pushToAccounting).
 * The pull anchor splits on it to recover the payment row id; payment ids
 * never contain ":".
 */
export const SETTLEMENT_KEY_SEPARATOR = ":";

/** What the caller should do with `post-payment` after the Draft write commits. */
export type PaymentPostAction = "post" | "void" | "none";

export interface UpsertPaymentDraftArgs {
  /** Provider id (mapping integration key), e.g. "rillet". */
  providerId: string;
  companyId: string;
  /** System user id for createdBy/updatedBy (and the post-payment userId). */
  actorId: string;
  /** accountDefault.bankCashAccount — payment.bankAccount is NOT NULL. */
  bankAccount: string;
  /** The composite sync entity id (`<documentRemoteId>:<paymentRemoteId>`). */
  paymentMappingId: string;
  /** Yields the next readable payment id (get_next_sequence). Called on insert. */
  getNextReadableId: () => Promise<string>;
  normalized: NormalizedPayment;
  /**
   * The Carbon document each remote document pays, when the caller knows it
   * without a document mapping. A Ramp payment request's bill is one: an
   * invoice may have several, and a mapping names one per invoice.
   */
  localDocumentIds?: ReadonlyMap<string, string>;
}

export interface UpsertPaymentDraftResult {
  paymentRowId: string;
  family: "ar" | "ap";
  postAction: PaymentPostAction;
  /**
   * Set when the provider payment is one Carbon made (its note names the
   * Carbon payment) but its link was lost: the mapping key to link it under,
   * the payment's id, or `<paymentId>:<documentId>` for one settlement of
   * several.
   */
  relinkKey?: string;
}

/** A provider document's mapping row for the payment's company and provider. */
type PaymentDocumentMapping = {
  entityId: string | null;
  externalId: string | null;
};

/** The mapped invoice/bill, read for the payment's company. */
type PaymentDocument = {
  id: string | null;
  partyId: string | null;
  currencyCode: string | null;
  exchangeRate: number | string | null;
  totalAmount: number | string | null;
  balance: number | string | null;
};

/** Everything the draft decision reads, scoped to the payment's company. */
export type PaymentDraftFacts = {
  providerId: string;
  /** The composite sync entity id, named in the refusal. */
  paymentMappingId: string;
  mappings: PaymentDocumentMapping[];
  documents: PaymentDocument[];
  company:
    | { baseCurrencyCode: string | null; companyGroupId: string | null }
    | undefined;
  /** The company group's precision of the payment and document currencies. */
  currencies: { code: string; decimalPlaces: number | null }[];
  /** The payment this provider payment is already recorded as. */
  existingPayment: { id: string; status: string } | null | undefined;
};

/** What to write for one pulled provider payment; a refusal throws. */
export type PaymentDraftPlan =
  | { postAction: "void" | "none"; paymentRowId: string }
  | {
      postAction: "post";
      payment: {
        paymentType: "Receipt" | "Disbursement";
        customerId: string | null;
        supplierId: string | null;
        paymentDate: string;
        postingDate: string;
        currencyCode: string;
        exchangeRate: number;
        totalAmount: number;
        reference: string;
      };
      settlements: {
        targetSalesInvoiceId?: string;
        targetPurchaseInvoiceId?: string;
        appliedAmount: number;
        sourceAmount: number;
        sourcePaymentId: null;
        fxGainLossAmount: number;
        discountAmount: number;
        writeOffAmount: number;
        sourceExchangeRate: number;
        targetExchangeRate: number;
        appliedDate: string;
      }[];
    };

/** The provider documents a payment settles (default: the single one). */
function linkedDocumentsOf(normalized: NormalizedPayment) {
  return normalized.linkedDocuments && normalized.linkedDocuments.length > 0
    ? normalized.linkedDocuments
    : [{ remoteId: normalized.documentRemoteId, amount: normalized.amount }];
}

/**
 * Decide the Draft payment + settlements for one pulled provider payment.
 * Unmapped linked documents are dropped (ownership skip); if none map, or a
 * fact the books depend on is missing or contradicts the provider, it throws.
 */
export function planPaymentDraft(
  facts: PaymentDraftFacts,
  normalized: NormalizedPayment
): PaymentDraftPlan {
  const { providerId, paymentMappingId, company, existingPayment } = facts;
  const { family, status } = normalized;
  const docEntityType = family === "ar" ? "invoice" : "bill";

  // A void or failure reverses what Carbon recorded: no document is read. A
  // deletion stub carries no lines, and its first document may be one only
  // the provider has (a payment that also settled a Carbon invoice).
  if (status !== "settled" && existingPayment) {
    return existingPayment.status === "Posted"
      ? { paymentRowId: existingPayment.id, postAction: "void" }
      : { paymentRowId: existingPayment.id, postAction: "none" };
  }
  const linked = linkedDocumentsOf(normalized);
  const idByRemote = new Map<string, string>();
  for (const row of facts.mappings) {
    if (!row.externalId || !row.entityId)
      throw new Error("Invalid provider document mapping");
    if (idByRemote.has(row.externalId))
      throw new Error("Ambiguous provider document mapping");
    idByRemote.set(row.externalId, row.entityId);
  }
  const invoiceById = new Map(
    facts.documents.map((invoice) => [invoice.id, invoice])
  );
  const resolved: {
    invoiceId: string;
    amount: number;
    exchangeRate: number;
    totalAmount: number;
    balance: number;
  }[] = [];
  let partyId: string | null = null;
  let documentCurrency: string | null = null;
  const resolvedIds = new Set<string>();
  for (const doc of linked) {
    const invoiceId = idByRemote.get(doc.remoteId);
    if (!invoiceId) continue; // Only genuinely unmapped provider documents are ownership skips.
    if (resolvedIds.has(invoiceId))
      throw new Error("Duplicate provider payment document application");
    resolvedIds.add(invoiceId);
    const invoice = invoiceById.get(invoiceId);
    if (!invoice?.partyId || !invoice.currencyCode)
      throw new Error(
        `Mapped ${docEntityType} ${invoiceId} is missing or has invalid company/party/currency metadata`
      );
    const rate = Number(invoice.exchangeRate);
    assertExchangeRate(rate);
    if (invoice.currencyCode === company?.baseCurrencyCode && rate !== 1)
      throw new Error("Base-currency document requires identity exchange rate");
    if (partyId && partyId !== invoice.partyId)
      throw new Error("Payment links documents for different parties");
    if (documentCurrency && documentCurrency !== invoice.currencyCode)
      throw new Error("Payment links unsupported document currency pair");
    partyId = invoice.partyId;
    documentCurrency = invoice.currencyCode;
    if (
      !Number.isFinite(doc.amount) ||
      doc.amount < 0 ||
      !Number.isFinite(Number(invoice.totalAmount)) ||
      !Number.isFinite(Number(invoice.balance))
    )
      throw new Error("Payment/document amount must be finite and nonnegative");
    resolved.push({
      invoiceId,
      amount: doc.amount,
      exchangeRate: rate,
      totalAmount: Number(invoice.totalAmount),
      balance: Number(invoice.balance)
    });
  }

  if (resolved.length === 0) {
    throw new Error(
      `No mapped ${docEntityType} for ${providerId} payment ${normalized.paymentRemoteId} (composite ${paymentMappingId}); the document must be pushed/mapped first`
    );
  }

  // ---- failed / void ------------------------------------------------------
  if (status !== "settled") {
    if (!existingPayment) {
      throw new Error(
        `${providerId} payment ${normalized.paymentRemoteId} is ${status} but was never recorded in Carbon — nothing to void`
      );
    }
    if (existingPayment.status === "Posted") {
      return { paymentRowId: existingPayment.id, postAction: "void" };
    }
    // Draft (never posted) or already Voided → nothing to reverse.
    return { paymentRowId: existingPayment.id, postAction: "none" };
  }

  // ---- settled ------------------------------------------------------------
  // An already-Posted payment is left untouched: re-drafting + re-posting would
  // orphan its journal and double-book Carbon's GL. The fast-bailout in the base
  // pull flow means we only get here when the remote genuinely changed.
  if (existingPayment && existingPayment.status === "Posted") {
    return { paymentRowId: existingPayment.id, postAction: "none" };
  }

  const paymentType = family === "ar" ? "Receipt" : "Disbursement";
  const currencyCode = normalized.currencyCode ?? documentCurrency;
  if (
    !company?.baseCurrencyCode ||
    !company.companyGroupId ||
    !currencyCode ||
    currencyCode !== documentCurrency
  )
    throw new Error("Unsupported payment/document currency pair");
  const exchangeRate =
    normalized.exchangeRate ??
    (currencyCode === company.baseCurrencyCode ? 1 : null);
  if (exchangeRate === null)
    throw new Error("Foreign-currency payment exchange rate is required");
  assertExchangeRate(exchangeRate);
  if (currencyCode === company.baseCurrencyCode && exchangeRate !== 1)
    throw new Error("Base-currency payment requires identity exchange rate");
  const currency = facts.currencies.find((row) => row.code === currencyCode);
  if (!currency || currency.decimalPlaces == null)
    throw new Error("Payment currency precision is required");
  const decimalPlaces = currency.decimalPlaces;
  if (
    !Number.isFinite(normalized.amount) ||
    normalized.amount <= 0 ||
    toDocumentAmount(normalized.amount, 1, decimalPlaces) !== normalized.amount
  )
    throw new Error(
      "Payment total must be positive in document currency precision"
    );
  let resolvedTotal = 0;
  for (const doc of resolved) {
    if (toDocumentAmount(doc.amount, 1, decimalPlaces) !== doc.amount)
      throw new Error("Payment principal exceeds document precision");
    const open = toDocumentAmount(
      Math.min(doc.totalAmount, doc.balance),
      doc.exchangeRate,
      decimalPlaces
    );
    if (doc.amount > open)
      // A card charged a cent more than the bill is the usual cause: the
      // accountant's fix is on the invoice, so say which one.
      throw new Error(
        `Payment of ${doc.amount} ${currencyCode} is more than the ${open} ${currencyCode} still open on the invoice.` +
          (normalized.family === "ap"
            ? " If the difference is rounding, use Adjust for Rounding on the purchase invoice, then retry."
            : "")
      );
    resolvedTotal += doc.amount;
  }
  if (round(resolvedTotal, decimalPlaces) > normalized.amount)
    throw new Error("Linked principal exceeds payment total");

  return {
    postAction: "post",
    payment: {
      paymentType,
      customerId: family === "ar" ? partyId : null,
      supplierId: family === "ap" ? partyId : null,
      paymentDate: normalized.paidDate,
      postingDate: normalized.paidDate,
      currencyCode,
      exchangeRate,
      totalAmount: normalized.amount,
      reference: normalized.reference
    },
    settlements: resolved
      .filter((r) => r.amount > 0)
      .map((r) => ({
        ...(family === "ar"
          ? { targetSalesInvoiceId: r.invoiceId }
          : { targetPurchaseInvoiceId: r.invoiceId }),
        appliedAmount: toBaseAmount(r.amount, r.exchangeRate),
        sourceAmount: r.amount,
        sourcePaymentId: null,
        fxGainLossAmount: calculateSettlementFx({
          appliedAmount: toBaseAmount(r.amount, r.exchangeRate),
          sourceAmount: r.amount,
          sourceExchangeRate: exchangeRate,
          isAR: family === "ar"
        }),
        discountAmount: 0,
        writeOffAmount: 0,
        sourceExchangeRate: exchangeRate,
        targetExchangeRate: r.exchangeRate,
        appliedDate: normalized.paidDate
      }))
  };
}

/**
 * Write (or reconcile) the Carbon Draft payment + settlements for one pulled
 * provider payment, inside the caller's Kysely transaction. Returns the payment
 * row id and the `post-payment` action the caller should invoke:
 *
 * - settled, no existing / non-Posted payment → write a Draft `payment` +
 *   one `invoiceSettlement` per mapped document → `postAction: "post"`.
 * - settled, existing payment already Posted → idempotent no-op → `"none"`
 *   (avoids re-drafting + double-posting a settled payment).
 * - failed/void, existing Posted payment → leave it Posted → `"void"`
 *   (post-payment's void requires status Posted).
 * - failed/void, existing non-Posted (or already Voided) → `"none"`.
 *
 * Unmapped linked documents are silently dropped (ownership skip); if NONE map,
 * throws — shouldSync should have skipped the change before reaching here.
 */
/** Providers whose pulled payments are checked against what Carbon recorded. */
export const PAYMENT_CHANGE_CHECK_PROVIDERS: ReadonlySet<string> = new Set([
  "quickbooks"
]);

/**
 * The Warning for a provider payment whose amount no longer matches what
 * Carbon recorded from it, or null when it still does. Amounts compare to
 * the cent.
 */
export function providerPaymentChange(args: {
  providerId: string;
  paymentRemoteId: string;
  recorded: number;
  remoteTotal: number;
}): JournalEntrySyncFailure | null {
  if (round(args.recorded, 2) === round(args.remoteTotal, 2)) return null;
  return {
    errorCode: "PROVIDER_CHANGED",
    warning: true,
    message: `Payment ${args.paymentRemoteId} now totals ${args.remoteTotal} in the accounting provider, but Carbon recorded ${args.recorded}: void the Carbon payment and record it again, or undo the change there`,
    metadata: {
      providerId: args.providerId,
      recorded: args.recorded,
      remoteTotal: args.remoteTotal
    }
  };
}

export async function upsertLocalPaymentDraft(
  tx: KyselyTx,
  args: UpsertPaymentDraftArgs
): Promise<UpsertPaymentDraftResult> {
  const {
    providerId,
    companyId,
    actorId,
    bankAccount,
    paymentMappingId,
    getNextReadableId,
    normalized
  } = args;
  const { family } = normalized;
  const mapping = createMappingService(tx, companyId);
  const docEntityType = family === "ar" ? "invoice" : "bill";
  const now = currentTime("UTC").toAbsoluteString();

  const linked = linkedDocumentsOf(normalized);

  const mappings = args.localDocumentIds
    ? [...args.localDocumentIds].map(([externalId, entityId]) => ({
        externalId,
        entityId
      }))
    : await tx
        .selectFrom("externalIntegrationMapping")
        .select(["entityId", "externalId"])
        .where("integration", "=", providerId)
        .where("entityType", "=", docEntityType)
        .where(
          "externalId",
          "in",
          linked.map((doc) => doc.remoteId)
        )
        .where("companyId", "=", companyId)
        .execute();
  const ids = [...new Set(mappings.map((row) => row.entityId))];
  const [company, documents] = await Promise.all([
    tx
      .selectFrom("company")
      .select(["baseCurrencyCode", "companyGroupId"])
      .where("id", "=", companyId)
      .executeTakeFirst(),
    ids.length === 0
      ? Promise.resolve([])
      : family === "ar"
        ? tx
            .selectFrom("salesInvoices")
            .select([
              "id",
              "customerId as partyId",
              "currencyCode",
              "exchangeRate",
              "totalAmount",
              "balance"
            ])
            .where("id", "in", ids)
            .where("companyId", "=", companyId)
            .execute()
        : tx
            .selectFrom("purchaseInvoices")
            .select([
              "id",
              "supplierId as partyId",
              "currencyCode",
              "exchangeRate",
              "totalAmount",
              "balance"
            ])
            .where("id", "in", ids)
            .where("companyId", "=", companyId)
            .execute()
  ]);
  // Idempotency anchor: the payment mapping under the composite id.
  const existingMapping = await mapping.getByExternalId(
    providerId,
    paymentMappingId,
    "payment"
  );
  // The mapping's entityId is either a bare payment row id (pull-created, or a
  // single-settlement push) or the multi-settlement push fan-out's
  // `<paymentId>:<targetDocumentId>` key — payment ids never contain ":", so
  // the prefix is always the row id. Without this, pulling back a payment
  // Carbon pushed with several settlements missed the row, re-inserted it, and
  // died on the mapping's unique-externalId constraint.
  // A provider payment Carbon made whose link was lost (cleared by "Start
  // fresh", say): link it to that payment rather than record the cash twice.
  if (!existingMapping && normalized.carbonPaymentId) {
    const own = await tx
      .selectFrom("payment")
      .select("id")
      .where("id", "=", normalized.carbonPaymentId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (own) {
      const settlements = await tx
        .selectFrom("invoiceSettlement")
        .select(["targetSalesInvoiceId", "targetPurchaseInvoiceId"])
        .where("paymentId", "=", own.id)
        .where("companyId", "=", companyId)
        .execute();
      const settledHere = new Set(mappings.map((row) => row.entityId));
      const target = settlements
        .map((row) => row.targetSalesInvoiceId ?? row.targetPurchaseInvoiceId)
        .find((id) => id !== null && settledHere.has(id));
      return {
        paymentRowId: own.id,
        family,
        postAction: "none",
        // One provider payment over several documents is the whole payment.
        relinkKey:
          settlements.length > 1 && settledHere.size === 1 && target
            ? `${own.id}${SETTLEMENT_KEY_SEPARATOR}${target}`
            : own.id
      };
    }
  }

  const existingPaymentId =
    existingMapping?.entityId?.split(SETTLEMENT_KEY_SEPARATOR)[0] ?? null;
  const existingPayment = existingPaymentId
    ? await tx
        .selectFrom("payment")
        .select(["id", "status", "totalAmount"])
        .where("id", "=", existingPaymentId)
        .where("companyId", "=", companyId)
        .executeTakeFirst()
    : null;

  // A posted payment is never re-drafted, so an amount edited in the
  // provider afterwards was dropped while the row read Completed.
  if (
    existingPayment?.status === "Posted" &&
    normalized.status === "settled" &&
    PAYMENT_CHANGE_CHECK_PROVIDERS.has(providerId)
  ) {
    const fanOutTarget =
      existingMapping?.entityId?.split(SETTLEMENT_KEY_SEPARATOR)[1] ?? null;
    let recorded = Number(existingPayment.totalAmount);
    if (fanOutTarget) {
      const settlement = await tx
        .selectFrom("invoiceSettlement")
        .select("sourceAmount")
        .where("paymentId", "=", existingPayment.id)
        .where("companyId", "=", companyId)
        .where((eb) =>
          eb.or([
            eb("targetSalesInvoiceId", "=", fanOutTarget),
            eb("targetPurchaseInvoiceId", "=", fanOutTarget)
          ])
        )
        .executeTakeFirst();
      if (settlement?.sourceAmount != null) {
        recorded = Number(settlement.sourceAmount);
      }
    }
    const changed = providerPaymentChange({
      providerId,
      paymentRemoteId: normalized.paymentRemoteId,
      recorded,
      remoteTotal: normalized.amount
    });
    if (changed) throw new JournalEntrySyncError(changed);
  }

  const currencyCodes = [
    normalized.currencyCode,
    ...documents.map((document) => document.currencyCode)
  ].filter((code) => code !== null);
  const currencies =
    company?.companyGroupId && currencyCodes.length > 0
      ? await tx
          .selectFrom("currency")
          .select(["code", "decimalPlaces"])
          .where("code", "in", currencyCodes)
          .where("companyGroupId", "=", company.companyGroupId)
          .execute()
      : [];

  const plan = planPaymentDraft(
    {
      providerId,
      paymentMappingId,
      mappings,
      documents,
      company,
      currencies,
      existingPayment
    },
    normalized
  );
  if (plan.postAction !== "post") {
    return {
      paymentRowId: plan.paymentRowId,
      family,
      postAction: plan.postAction
    };
  }

  let paymentRowId: string;
  if (existingPayment) {
    paymentRowId = existingPayment.id;
    const redrafted = await tx
      .updateTable("payment")
      .set({
        status: "Draft",
        ...plan.payment,
        bankAccount,
        journalId: null,
        postedAt: null,
        postedBy: null,
        voidedAt: null,
        voidedBy: null,
        updatedBy: actorId,
        updatedAt: now
      })
      .where("id", "=", paymentRowId)
      .where("companyId", "=", companyId)
      .where("status", "in", paymentStatus.from("Draft"))
      .returning("id")
      .executeTakeFirst();
    // Posted since it was read: leave it, as the plan does for a Posted payment.
    if (!redrafted) return { paymentRowId, family, postAction: "none" };
  } else {
    const readableId = await getNextReadableId();
    const inserted = await tx
      .insertInto("payment")
      .values({
        paymentId: readableId,
        status: "Draft",
        ...plan.payment,
        bankAccount,
        companyId,
        createdBy: actorId,
        createdAt: now
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    paymentRowId = inserted.id;

    // Link the payment mapping under the composite id so a later pull finds it.
    // (The base pull flow also links id → composite remoteId; both are the same
    // upsert, so this is idempotent and keeps the write self-contained.)
    await mapping.link("payment", paymentRowId, providerId, paymentMappingId, {
      createdBy: actorId
    });
  }

  // Replace this payment's settlements (one per mapped document). A zero-amount
  // settlement is skipped — invoiceSettlement requires a positive component sum.
  await tx
    .deleteFrom("invoiceSettlement")
    .where("paymentId", "=", paymentRowId)
    .where("companyId", "=", companyId)
    .execute();

  const settlementRows = plan.settlements.map((settlement) => ({
    ...settlement,
    paymentId: paymentRowId,
    companyId,
    createdBy: actorId
  }));

  if (settlementRows.length > 0) {
    await tx.insertInto("invoiceSettlement").values(settlementRows).execute();
  }

  return { paymentRowId, family, postAction: "post" };
}
