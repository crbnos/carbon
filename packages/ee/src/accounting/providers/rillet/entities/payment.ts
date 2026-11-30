// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { NormalizedPayment } from "../../../core/payment-application";
import {
  PAYMENT_TARGET_LABELS,
  type PaymentPushContext,
  PaymentSyncerBase
} from "../../../core/payment-syncer";
import { JournalEntrySyncError } from "../../../core/posting";
import type { ShouldSyncContext } from "../../../core/types";
import type { Rillet, RilletLocalPayment } from "../models";
import { buildRilletIdempotencyKey, type RilletProvider } from "../provider";
import { RILLET_LEGACY_REIMBURSEMENT_REMOTE_KIND } from "./bill";
import {
  loadCompanyBaseCurrency,
  loadCurrencyDecimalPlaces,
  loadRilletAccountCodesById,
  RILLET_CARBON_REFERENCE_TYPE,
  toRilletMoney
} from "./shared";

// Re-exported for the payment tests (moved to the family-agnostic core, where
// the runtime document-status boundary now lives — post-payment owns status).

/**
 * RilletPaymentSyncer — the AR payment syncer for Rillet, on the shared
 * `PaymentSyncerBase`. Rillet invoice payments (recorded against pushed native
 * invoices) settle Carbon sales invoices; the base writes a Draft `payment` +
 * `invoiceSettlement` and then invokes the native `post-payment` server function
 * (GL journal + Posted/Voided status). Carbon-originated payments push and void through native payment endpoints.
 *
 * Entity-id contract: the sync operation's entityId is a COMPOSITE. AR keeps
 * the prefix-less `"<invoiceRemoteId>:<paymentRemoteId>"` form (back-compat with
 * stored AR mappings); AP uses a `"bill:<billRemoteId>:<billPaymentRemoteId>"`
 * form. Rillet payments are only addressable through their document
 * (GET /invoices/{id}/payments, GET /bills/{id}/payments), and the drain hands
 * syncers nothing but entity ids, so the composite makes the syncer
 * self-sufficient. Mappings under entityType "payment" are stored against the
 * composite id. The `bill:` prefix is also the family discriminator the syncer
 * branches on (and the shape later QBO/Xero payment syncers mirror).
 *
 * v1 simplification (documented): exchange rates are recorded as 1 (Rillet
 * payments settle same-currency native invoices / AP bills).
 */

const SYNC_ID_SEPARATOR = ":";
/** AP composite-id document discriminator prefix. AR is prefix-less. */
const BILL_PREFIX = "bill:";
/**
 * AP composite-id prefix for an employee-reimbursement payout. A second AP
 * prefix rather than a second family: the reimbursement IS an AP document, but
 * its payments live under `/reimbursements/{id}/payments`, a different id space
 * from `/bills/{id}/payments` — so the prefix is what stops a void deleting
 * the wrong provider object.
 */
const REIMBURSEMENT_PREFIX = "reimbursement:";

/** Which Rillet document a composite payment id hangs off. */
export type RilletPaymentDocumentKind = "invoice" | "bill" | "reimbursement";

/** Composite sync entity id for one Rillet invoice payment (AR, prefix-less). */
export function getRilletPaymentSyncEntityId(
  invoiceRemoteId: string,
  paymentRemoteId: string
): string {
  return `${invoiceRemoteId}${SYNC_ID_SEPARATOR}${paymentRemoteId}`;
}

/** Composite sync entity id for one Rillet bill payment (AP, `bill:` prefix). */
export function getRilletBillPaymentSyncEntityId(
  billRemoteId: string,
  billPaymentRemoteId: string
): string {
  return `${BILL_PREFIX}${billRemoteId}${SYNC_ID_SEPARATOR}${billPaymentRemoteId}`;
}

/**
 * Composite sync entity id for one Rillet reimbursement payment
 * (AP, `reimbursement:` prefix).
 */
export function getRilletReimbursementPaymentSyncEntityId(
  reimbursementRemoteId: string,
  paymentRemoteId: string
): string {
  return `${REIMBURSEMENT_PREFIX}${reimbursementRemoteId}${SYNC_ID_SEPARATOR}${paymentRemoteId}`;
}

/**
 * Split a composite payment entity id into its family, the KIND of document it
 * hangs off, the document remote id and the payment remote id. A `bill:`
 * prefix marks an AP bill payment and `reimbursement:` an AP reimbursement
 * payout; anything else is the back-compat AR form. Throws on a malformed id.
 */
export function parseRilletPaymentSyncEntityId(entityId: string): {
  family: "ar" | "ap";
  kind: RilletPaymentDocumentKind;
  documentRemoteId: string;
  paymentRemoteId: string;
} {
  const kind: RilletPaymentDocumentKind = entityId.startsWith(BILL_PREFIX)
    ? "bill"
    : entityId.startsWith(REIMBURSEMENT_PREFIX)
      ? "reimbursement"
      : "invoice";
  const prefixLength =
    kind === "bill"
      ? BILL_PREFIX.length
      : kind === "reimbursement"
        ? REIMBURSEMENT_PREFIX.length
        : 0;
  const remainder = entityId.slice(prefixLength);

  const separatorIndex = remainder.indexOf(SYNC_ID_SEPARATOR);
  if (separatorIndex <= 0 || separatorIndex === remainder.length - 1) {
    throw new Error(
      `Invalid Rillet payment sync entity id "${entityId}" — expected "<invoiceRemoteId>:<paymentRemoteId>", "bill:<billRemoteId>:<billPaymentRemoteId>" or "reimbursement:<reimbursementRemoteId>:<paymentRemoteId>"`
    );
  }
  return {
    family: kind === "invoice" ? "ar" : "ap",
    kind,
    documentRemoteId: remainder.slice(0, separatorIndex),
    paymentRemoteId: remainder.slice(separatorIndex + 1)
  };
}

/** A payment object carrying the shared amount/currency wire shape. */
type RilletPaymentAmountLike =
  | Rillet.InvoicePayment
  | Rillet.BillPayment
  | Rillet.ReimbursementPayment;

/**
 * Numeric amount from either wire shape: the list endpoint's
 * `{ amount: { amount: "100.00", currency } }` or the webhook's flat
 * `amount` + `currency`. Shared by AR invoice payments and AP bill payments.
 */
export function getRilletPaymentAmount(
  remote: RilletPaymentAmountLike
): number {
  const raw = remote.amount;
  if (raw && typeof raw === "object") return Number(raw.amount) || 0;
  if (typeof raw === "string" || typeof raw === "number") {
    return Number(raw) || 0;
  }
  return 0;
}

/** Currency from either wire shape (see getRilletPaymentAmount). */
export function getRilletPaymentCurrency(
  remote: RilletPaymentAmountLike
): string | null {
  if (remote.amount && typeof remote.amount === "object") {
    return remote.amount.currency ?? null;
  }
  return remote.currency ?? null;
}

/**
 * Normalize a Rillet invoice payment onto the local shape. Pure — exported for
 * tests. The invoice id / composite id are completed from the operation's
 * entity id (the list-endpoint invoice_id is carried through when present).
 */
export function mapRilletPaymentToLocal(
  remote: Rillet.InvoicePayment
): Partial<RilletLocalPayment> {
  const date = (
    remote.date ??
    remote.payment_date ??
    remote.updated_at ??
    remote.created_at ??
    new Date().toISOString()
  ).slice(0, 10);

  return {
    paymentRemoteId: remote.id,
    ...(remote.invoice_id ? { invoiceRemoteId: remote.invoice_id } : {}),
    amount: getRilletPaymentAmount(remote),
    currencyCode: getRilletPaymentCurrency(remote),
    date,
    status: remote.status,
    updatedAt: remote.updated_at ?? new Date().toISOString()
  };
}

/**
 * Every Rillet payment wire shape the syncer handles: AR invoice, AP bill and
 * the AP employee-reimbursement payout. All three carry the same
 * amount/currency/date shape, differing only in their parent-link field.
 */
type RilletPayment =
  | Rillet.InvoicePayment
  | Rillet.BillPayment
  | Rillet.ReimbursementPayment;

/** Rillet payment + composite entity id → the family-agnostic payment. */
export function normalizeRilletPayment(
  remote: RilletPayment,
  entityId: string
): NormalizedPayment {
  const { family, documentRemoteId, paymentRemoteId } =
    parseRilletPaymentSyncEntityId(entityId);

  if (family === "ap") {
    const bill = remote as Rillet.BillPayment;
    const paidDate = (
      bill.date ??
      bill.payment_date ??
      bill.updated_at ??
      bill.created_at ??
      new Date().toISOString()
    ).slice(0, 10);

    return {
      family: "ap",
      documentRemoteId,
      paymentRemoteId,
      amount: getRilletPaymentAmount(bill),
      currencyCode: getRilletPaymentCurrency(bill),
      exchangeRate: null,
      paidDate,
      // The Rillet bill-payment id is the human/provider reference.
      reference: paymentRemoteId,
      status: bill.status === "FAILED" ? "failed" : "settled"
    };
  }

  const local = mapRilletPaymentToLocal(remote as Rillet.InvoicePayment);

  return {
    family: "ar",
    documentRemoteId,
    paymentRemoteId,
    amount: local.amount ?? 0,
    currencyCode: local.currencyCode ?? null,
    exchangeRate: null,
    paidDate: local.date ?? new Date().toISOString().slice(0, 10),
    reference: paymentRemoteId,
    status:
      (remote as Rillet.InvoicePayment).status === "FAILED"
        ? "failed"
        : "settled"
  };
}

export class RilletPaymentSyncer extends PaymentSyncerBase<RilletPayment> {
  private get rilletProvider(): RilletProvider {
    return this.provider as RilletProvider;
  }

  /** Rillet accepts Carbon-born payments back out (Phase G). */
  protected override supportsPaymentPush = true;
  protected override supportsPaymentVoidPush = true;

  protected override async voidRemotePayment(
    compositeId: string
  ): Promise<void> {
    const { kind, documentRemoteId, paymentRemoteId } =
      parseRilletPaymentSyncEntityId(compositeId);
    if (kind === "reimbursement") {
      await this.rilletProvider.deleteReimbursementPayment(
        documentRemoteId,
        paymentRemoteId
      );
      return;
    }
    if (kind === "bill") {
      await this.rilletProvider.deleteBillPayment(
        documentRemoteId,
        paymentRemoteId
      );
      return;
    }
    await this.rilletProvider.deleteInvoicePayment(
      documentRemoteId,
      paymentRemoteId
    );
  }

  /** company.baseCurrencyCode, read once per syncer instance (FX gate). */
  private baseCurrencyPromise?: Promise<string>;

  private getBaseCurrency(): Promise<string> {
    if (!this.baseCurrencyPromise) {
      this.baseCurrencyPromise = loadCompanyBaseCurrency(
        this.database,
        this.companyId
      );
    }
    return this.baseCurrencyPromise;
  }

  /**
   * `currency.decimalPlaces` per currency code, read once per code per syncer
   * instance. A payment is a SETTLEMENT amount, so its scale is the currency's
   * own: JPY settles at 0 decimals, BHD/KWD at 3. `PaymentPushContext` carries
   * the currency code but no precision, so the syncer resolves it here.
   */
  private currencyDecimalsPromises = new Map<string, Promise<number>>();

  private getCurrencyDecimals(currencyCode: string): Promise<number> {
    let pending = this.currencyDecimalsPromises.get(currencyCode);
    if (!pending) {
      pending = loadCurrencyDecimalPlaces(this.database, {
        companyId: this.companyId,
        currencyCode
      }).catch((error) => {
        this.currencyDecimalsPromises.delete(currencyCode);
        throw error;
      });
      this.currencyDecimalsPromises.set(currencyCode, pending);
    }
    return pending;
  }

  /** Carbon account.id → Rillet account code, read once per syncer instance. */
  private accountCodesByIdPromise?: Promise<Map<string, string>>;

  private getAccountCodesById(): Promise<Map<string, string>> {
    if (!this.accountCodesByIdPromise) {
      this.accountCodesByIdPromise = loadRilletAccountCodesById(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      });
    }
    return this.accountCodesByIdPromise;
  }

  // =================================================================
  // 1. REMOTE FETCH — composite id → list the document's payments
  // =================================================================

  async fetchRemote(entityId: string): Promise<RilletPayment | null> {
    const { kind, documentRemoteId, paymentRemoteId } =
      parseRilletPaymentSyncEntityId(entityId);

    const payments = await this.listPaymentsForDocument(kind, documentRemoteId);
    return payments.find((payment) => payment.id === paymentRemoteId) ?? null;
  }

  /** The document's payment list, routed by the composite id's kind. */
  private listPaymentsForDocument(
    kind: RilletPaymentDocumentKind,
    documentRemoteId: string
  ): Promise<RilletPayment[]> {
    if (kind === "reimbursement") {
      return this.rilletProvider.listReimbursementPayments(documentRemoteId);
    }
    if (kind === "bill") {
      return this.rilletProvider.listBillPayments(documentRemoteId);
    }
    return this.rilletProvider.listInvoicePayments(documentRemoteId);
  }

  /**
   * Keyed by the COMPOSITE entity id (the base pull workflow uses the map keys
   * as remote ids, and the drain matches results back to operations by
   * entityId). One listing per distinct document per batch (AR invoices and AP
   * bills share the cache key space via the composite prefix).
   */
  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, RilletPayment>> {
    const result = new Map<string, RilletPayment>();
    const paymentsByDocument = new Map<string, RilletPayment[]>();

    for (const entityId of ids) {
      const { kind, documentRemoteId, paymentRemoteId } =
        parseRilletPaymentSyncEntityId(entityId);

      // The KIND-qualified document id is the cache key, so an AR invoice, an
      // AP bill and a reimbursement that happen to share a remote id never
      // collide.
      const cacheKey = `${kind}:${documentRemoteId}`;
      let payments = paymentsByDocument.get(cacheKey);
      if (!payments) {
        payments = await this.listPaymentsForDocument(kind, documentRemoteId);
        paymentsByDocument.set(cacheKey, payments);
      }

      const payment = payments.find((p) => p.id === paymentRemoteId);
      if (payment) result.set(entityId, payment);
    }

    return result;
  }

  // =================================================================
  // 2. TIMESTAMP + SHOULD SYNC
  // =================================================================

  protected getRemoteUpdatedAt(remote: RilletPayment): Date | null {
    if (!remote.updated_at) return null;
    const parsed = new Date(remote.updated_at);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<RilletPayment, RilletPayment>
  ): Promise<boolean | string> {
    // Push is gated entirely in PaymentSyncerBase.pushToAccounting (origin,
    // documents-mode, single-settlement, FX) — shouldSync only governs the pull.
    const { family, documentRemoteId } = parseRilletPaymentSyncEntityId(
      context.entityId
    );

    // Documents-mode gate: inbound payment sync-back is allowed only when the
    // payment's AR/AP family is in `documents` mode (Carbon owns the settled
    // documents). A `journals`/`none` family does not pull payments — a benign
    // skip, like the ownership skip below. An unconfigured integration defaults
    // to documents, preserving today's Rillet AR behavior.
    if (!(await this.isPaymentSyncbackEnabled(family))) {
      return `payment sync-back is disabled: the ${family} family is not in documents mode`;
    }

    // Ownership gate: Rillet feeds/webhooks are organization-level and cannot be
    // filtered by subsidiary, so with several Carbon instances writing to one
    // Rillet org (one subsidiary each), every instance receives every payment
    // event. The pushed document's mapping is the ownership record: no local
    // mapping means the invoice/bill belongs to another instance's subsidiary or
    // was created directly in Rillet — either way there is no Carbon document to
    // settle here, and that is a benign skip, not a failure.
    if (family === "ap") {
      const purchaseInvoiceId = await this.mappingService.getEntityId(
        this.provider.id,
        documentRemoteId,
        "bill"
      );
      if (!purchaseInvoiceId) {
        return `Rillet bill ${documentRemoteId} has no Carbon mapping — the payment belongs to another Carbon instance's subsidiary or to a bill created directly in Rillet`;
      }
    } else {
      const salesInvoiceId = await this.mappingService.getEntityId(
        this.provider.id,
        documentRemoteId,
        "invoice"
      );
      if (!salesInvoiceId) {
        return `Rillet invoice ${documentRemoteId} has no Carbon mapping — the payment belongs to another Carbon instance's subsidiary or to an invoice created directly in Rillet`;
      }
    }

    // A payment first seen as FAILED was never recorded — nothing to void.
    if (context.remoteEntity?.status === "FAILED" && context.isFirstSync) {
      return "Failed Rillet payment was never recorded in Carbon — nothing to do";
    }

    // FX gate: mapToNormalized hardcodes exchangeRate 1 (a documented v1
    // same-currency simplification), which would silently mis-state a
    // cross-currency settlement. Park (skip with reason) any payment whose
    // currency differs from the company base currency; a same-currency or
    // currency-less payment proceeds unchanged.
    const paymentCurrency = context.remoteEntity
      ? getRilletPaymentCurrency(context.remoteEntity)
      : null;
    if (paymentCurrency) {
      const baseCurrency = await this.getBaseCurrency();
      if (paymentCurrency !== baseCurrency) {
        return `FX payment (${paymentCurrency} ≠ base ${baseCurrency}) — not supported v1`;
      }
    }

    return true;
  }

  // =================================================================
  // 3. NORMALIZATION (Rillet -> family-agnostic NormalizedPayment)
  // =================================================================

  protected mapToNormalized(
    remote: RilletPayment,
    entityId: string
  ): NormalizedPayment {
    return normalizeRilletPayment(remote, entityId);
  }

  // =================================================================
  // 4. PUSH (Phase G — Carbon-born payment → Rillet payment document)
  // =================================================================

  /**
   * Create one Rillet payment for the settled document. Resolves the document's
   * Rillet id and the bank account's Rillet code from the mappings. A missing
   * document mapping → UNSYNCED_DOCUMENT Warning (the bill/invoice must sync
   * first — a dependency-ordering issue, NOT a missing account); a missing bank
   * account code → UNMAPPED_ACCOUNTS Warning (map it on the integration settings
   * page). Otherwise POSTs the payment and returns its id + the composite mapping id.
   */
  protected override async pushRemotePayment(
    context: PaymentPushContext
  ): Promise<{ remoteId: string; compositeEntityId: string }> {
    const documentLabel = PAYMENT_TARGET_LABELS[context.targetEntityType];
    // `getByEntity`, not `getExternalId`: same row, same single query (it is a
    // `selectAll` of the identical WHERE), and the legacy `remoteKind` stamp
    // below is on that row. Reading the id without the metadata is what lost
    // the legacy branch.
    const documentMapping = await this.mappingService.getByEntity(
      context.targetEntityType,
      context.targetDocumentId,
      this.provider.id
    );
    const documentRemoteId = documentMapping?.externalId;
    if (!documentRemoteId) {
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        message: `The settled ${documentLabel} has not synced to Rillet yet — sync it, then retry the payment`,
        warning: true,
        metadata: { targetDocumentId: context.targetDocumentId }
      });
    }

    // A native `reimbursement` target — OR a LEGACY `bill` whose remote id
    // lives in the `/reimbursements` id space. Between #1503 (2026-09-20) and
    // the native reimbursement entity the bill syncer wrote an
    // employee-supplier purchase invoice to `/reimbursements` and stamped
    // `remoteKind: "reimbursement"` on the mapping; that stamp is the ONLY
    // record of which id space the remote id belongs to, and
    // `RilletBillSyncer.deleteRemote` reads the same one for the void.
    // Without this the payout POSTs `/bills/{reimbursementId}/payments`,
    // which 404s and throws (`writeEntity` → `throwRilletApiError`) — visible
    // as a Failed ledger row, but a Failed payout is still a payout that
    // never closed, and the endpoint to close it correctly now exists.
    const paysReimbursement =
      context.targetEntityType === "reimbursement" ||
      documentMapping?.metadata?.remoteKind ===
        RILLET_LEGACY_REIMBURSEMENT_REMOTE_KIND;

    const accountCode = (await this.getAccountCodesById()).get(
      context.bankAccountId
    );
    if (!accountCode) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `The payment's bank/cash account is not mapped to a Rillet account — map it on the integration settings page, then retry`,
        warning: true,
        metadata: { bankAccountId: context.bankAccountId }
      });
    }

    const decimalPlaces = await this.getCurrencyDecimals(context.currencyCode);

    const payload = {
      amount: toRilletMoney(
        context.amount,
        context.currencyCode,
        decimalPlaces
      ),
      date: context.paidDate,
      account_code: accountCode,
      external_references: [
        { type: RILLET_CARBON_REFERENCE_TYPE, id: context.carbonPaymentId }
      ]
    };

    const idempotencyKey = buildRilletIdempotencyKey({
      companyId: this.companyId,
      operation: paysReimbursement
        ? "create reimbursement payment"
        : context.family === "ar"
          ? "create invoice payment"
          : "create bill payment",
      localId: `${context.carbonPaymentId}:${context.targetDocumentId}`
    });

    if (paysReimbursement) {
      const created = await this.rilletProvider.createReimbursementPayment(
        documentRemoteId,
        payload,
        idempotencyKey
      );
      return {
        remoteId: created.id,
        compositeEntityId: getRilletReimbursementPaymentSyncEntityId(
          documentRemoteId,
          created.id
        )
      };
    }

    const created =
      context.family === "ar"
        ? await this.rilletProvider.createInvoicePayment(
            documentRemoteId,
            payload,
            idempotencyKey
          )
        : await this.rilletProvider.createBillPayment(
            documentRemoteId,
            payload,
            idempotencyKey
          );

    const compositeEntityId =
      context.family === "ar"
        ? getRilletPaymentSyncEntityId(documentRemoteId, created.id)
        : getRilletBillPaymentSyncEntityId(documentRemoteId, created.id);

    return { remoteId: created.id, compositeEntityId };
  }
}
