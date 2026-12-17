// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { getLogger } from "@carbon/logger";
import { createMappingService } from "../../../core/external-mapping";
import { DOCUMENT_SYNC_FAMILY, syncHoldDate } from "../../../core/models";
import type { NormalizedPayment } from "../../../core/payment-application";
import {
  PAYMENT_TARGET_LABELS,
  type PaymentPushContext,
  PaymentSyncerBase
} from "../../../core/payment-syncer";
import {
  JournalEntrySyncError,
  resolvePostingSyncSettings
} from "../../../core/posting";
import { EMPLOYEE_VENDOR_ENTITY_TYPE } from "../../../core/reimbursement-source";
import type { ShouldSyncContext } from "../../../core/types";
import { parseQboDate, type Qbo, type QboCreatePayload } from "../models";
import { type QboProvider, qboCreateRetry } from "../provider";
import {
  findCompanyAccount,
  loadQboAccountRefsById,
  QBO_DOC_NUMBER_MAX_LENGTH
} from "./shared";

const logger = getLogger("ee", "accounting", "quickbooks");
/**
 * QboPaymentSyncer — the first QBO payment syncer, on the shared
 * `PaymentSyncerBase`. QBO `BillPayment` objects settle Carbon purchase
 * invoices (AP); QBO `Payment` objects settle Carbon sales invoices (AR). The
 * base writes a Draft `payment` + `invoiceSettlement` and then invokes the
 * native `post-payment` server function (GL journal + Posted/Voided status).
 * Two-way as of Phase G: a Carbon-born Posted payment pushes back out as a QBO
 * Payment (AR) / BillPayment (AP) document (see `pushRemotePayment`).
 *
 * Entity-id contract: the sync operation's entityId is a COMPOSITE, kept
 * identical to the Rillet AP convention. AR is prefix-less
 * `"<invoiceRemoteId>:<paymentRemoteId>"`; AP is
 * `"bill:<primaryBillRemoteId>:<billPaymentRemoteId>"`. For a multi-bill
 * BillPayment the composite carries the FIRST linked bill (for
 * `dependsOnMapping` + the ownership skip), and `mapToNormalized` returns
 * `linkedDocuments` for ALL `Line[].LinkedTxn{TxnType:"Bill"}` so the core fans
 * settlements out over the mapped ones. The `bill:` prefix is also the family
 * discriminator the syncer branches on.
 *
 * Unlike Rillet, QBO payments are directly addressable by id, so `fetchRemote`
 * parses out the `paymentRemoteId` and queries the object directly; the
 * document half of the composite is only used for `dependsOnMapping` + the
 * shouldSync ownership skip.
 */

const SYNC_ID_SEPARATOR = ":";
/** AP composite-id family discriminator prefix. AR is prefix-less. */
const BILL_PREFIX = "bill:";

/** Composite sync entity id for one QBO invoice payment (AR, prefix-less). */
export function getQboPaymentSyncEntityId(
  invoiceRemoteId: string,
  paymentRemoteId: string
): string {
  return `${invoiceRemoteId}${SYNC_ID_SEPARATOR}${paymentRemoteId}`;
}

/** Composite sync entity id for one QBO bill payment (AP, `bill:` prefix). */
export function getQboBillPaymentSyncEntityId(
  billRemoteId: string,
  billPaymentRemoteId: string
): string {
  return `${BILL_PREFIX}${billRemoteId}${SYNC_ID_SEPARATOR}${billPaymentRemoteId}`;
}

/**
 * Split a composite payment entity id into its family, primary document remote
 * id, and payment remote id. A `bill:` prefix marks the AP form; anything else
 * is the AR form. Throws on a malformed id.
 */
export function parseQboPaymentSyncEntityId(entityId: string): {
  family: "ar" | "ap";
  documentRemoteId: string;
  paymentRemoteId: string;
} {
  const isBill = entityId.startsWith(BILL_PREFIX);
  const remainder = isBill ? entityId.slice(BILL_PREFIX.length) : entityId;

  const separatorIndex = remainder.indexOf(SYNC_ID_SEPARATOR);
  if (separatorIndex <= 0 || separatorIndex === remainder.length - 1) {
    throw new Error(
      `Invalid QuickBooks Online payment sync entity id "${entityId}" — expected "<invoiceRemoteId>:<paymentRemoteId>" or "bill:<billRemoteId>:<billPaymentRemoteId>"`
    );
  }
  return {
    family: isBill ? "ap" : "ar",
    documentRemoteId: remainder.slice(0, separatorIndex),
    paymentRemoteId: remainder.slice(separatorIndex + 1)
  };
}

/** Either QBO payment wire shape the syncer handles (AR Payment / AP BillPayment). */
export type QboPayment = Qbo.Payment | Qbo.BillPayment;

/**
 * Every document (Bill for AP, Invoice for AR) a QBO payment applies to, with
 * the per-line applied amount. Reads `Line[].LinkedTxn` filtered to the
 * family's `TxnType`. A line with several LinkedTxn contributes each matching
 * one at the line's `Amount` (QBO writes one Bill/Invoice per line in
 * practice). Pure — exported for tests.
 */
export function getQboPaymentLinkedDocuments(
  remote: QboPayment,
  txnType: "Bill" | "Invoice"
): { remoteId: string; amount: number }[] {
  const docs: { remoteId: string; amount: number }[] = [];
  for (const line of remote.Line ?? []) {
    for (const linked of line.LinkedTxn ?? []) {
      if (linked.TxnType === txnType) {
        docs.push({ remoteId: linked.TxnId, amount: line.Amount ?? 0 });
      }
    }
  }
  return docs;
}

/**
 * Build the canonical composite sync entity id + primary document remote id
 * from a fetched QBO payment object. Used by both the CDC `listChanges` sweep
 * and the notification-only webhook so BOTH enqueue the IDENTICAL composite —
 * the composite is the `payment` mapping key, so a mismatch between the two
 * paths would double-record the settlement. Returns null when the payment
 * settles no Bill/Invoice (nothing for Carbon to settle). Pure — exported for
 * tests + the webhook route.
 */
export function buildQboPaymentSyncChange(
  remote: QboPayment,
  family: "ar" | "ap"
): { entityId: string; documentRemoteId: string } | null {
  const docs = getQboPaymentLinkedDocuments(
    remote,
    family === "ap" ? "Bill" : "Invoice"
  );
  const primary = docs[0];
  if (!primary) return null;

  return {
    documentRemoteId: primary.remoteId,
    entityId:
      family === "ap"
        ? getQboBillPaymentSyncEntityId(primary.remoteId, remote.Id)
        : getQboPaymentSyncEntityId(primary.remoteId, remote.Id)
  };
}

/** The bank or card account a QuickBooks payment moved, and its check number. */
export function qboPaymentDetail(remote: QboPayment): {
  account?: Qbo.Ref;
  number?: string;
} {
  const bill = remote as Qbo.BillPayment;
  const receipt = remote as Qbo.Payment;
  return {
    account:
      receipt.DepositToAccountRef ??
      bill.CheckPayment?.BankAccountRef ??
      bill.CreditCardPayment?.CCAccountRef,
    number: receipt.PaymentRefNum || bill.DocNumber || undefined
  };
}

/** QBO payment + composite entity id → the family-agnostic payment. */
export function normalizeQboPayment(
  remote: QboPayment,
  entityId: string
): NormalizedPayment {
  const { family, documentRemoteId, paymentRemoteId } =
    parseQboPaymentSyncEntityId(entityId);

  const totalAmt = remote.TotalAmt ?? 0;
  const linked = getQboPaymentLinkedDocuments(
    remote,
    family === "ap" ? "Bill" : "Invoice"
  );

  // TotalAmt fallback for a single linked document whose line amount is
  // absent (QBO usually populates line Amount, but be defensive).
  if (linked.length === 1 && linked[0] && linked[0].amount === 0) {
    linked[0].amount = totalAmt;
  }

  // Settlement fan-out only over positive applications; a void (TotalAmt 0,
  // zeroed lines) drops to the documentRemoteId fallback in the core, which
  // resolves the existing payment mapping to reverse it.
  const linkedDocuments = linked.filter((doc) => doc.amount > 0);

  const paidDate = (remote.TxnDate ?? new Date().toISOString()).slice(0, 10);
  const carbonPaymentId = carbonPaymentIdFromNote(remote.PrivateNote);

  return {
    family,
    documentRemoteId,
    paymentRemoteId,
    amount: totalAmt,
    currencyCode: remote.CurrencyRef?.value ?? null,
    exchangeRate: remote.ExchangeRate == null ? null : 1 / remote.ExchangeRate,
    paidDate,
    // The QBO (bill) payment Id is the human/provider reference.
    reference: paymentRemoteId,
    // No status enum on QBO payments; a void zeroes TotalAmt.
    status: totalAmt === 0 ? "void" : "settled",
    ...(carbonPaymentId ? { carbonPaymentId } : {}),
    ...(linkedDocuments.length > 0 ? { linkedDocuments } : {})
  };
}

export class QboPaymentSyncer extends PaymentSyncerBase<QboPayment> {
  private get qboProvider(): QboProvider {
    return this.provider as QboProvider;
  }

  /** QBO accepts Carbon-born payments back out (Phase G). */
  protected override supportsPaymentPush = true;

  /** A Carbon payment voided after it pushed is voided in QuickBooks. */
  protected override supportsPaymentVoidPush = true;

  protected override async voidRemotePayment(
    compositeId: string,
    metadata: Record<string, unknown> | null
  ): Promise<void> {
    const { family, paymentRemoteId } =
      parseQboPaymentSyncEntityId(compositeId);
    await this.qboProvider.removeTransaction(
      family === "ap" ? "billpayment" : "payment",
      paymentRemoteId
    );
    // The payment applied the entry, so it goes once the payment no longer
    // does; left behind it would be an open credit on the customer or vendor.
    const adjustmentEntryId = metadata?.[ADJUSTMENT_ENTRY_KEY];
    if (typeof adjustmentEntryId === "string") {
      await this.qboProvider.removeTransaction(
        "journalentry",
        adjustmentEntryId
      );
    }
  }

  /** Carbon account.id → QBO AccountRef, read once per syncer instance. */
  private accountRefsByIdPromise?: Promise<Map<string, Qbo.Ref>>;

  private getAccountRefsById(): Promise<Map<string, Qbo.Ref>> {
    if (!this.accountRefsByIdPromise) {
      this.accountRefsByIdPromise = loadQboAccountRefsById(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      });
    }
    return this.accountRefsByIdPromise;
  }

  // =================================================================
  // 1. REMOTE FETCH — composite id → the payment is addressable by id
  // =================================================================

  async fetchRemote(entityId: string): Promise<QboPayment | null> {
    const { family, paymentRemoteId } = parseQboPaymentSyncEntityId(entityId);
    const remote =
      family === "ap"
        ? await this.qboProvider.getBillPayment(paymentRemoteId)
        : await this.qboProvider.getPayment(paymentRemoteId);

    // Not found → a hard-deleted payment. The pull sweep only enqueues a
    // composite whose payment mapping still exists (it resolves the composite
    // FROM that mapping when a CDC tombstone arrives), so a 404 here means the
    // QBO object was deleted after we recorded it. Return a tombstone marker so
    // the base flows into the void path: `mapToNormalized` reads no amount/lines
    // → amount 0 → status "void", reversing the previously-recorded Carbon
    // payment. A first-ever pull that 404s is caught by shouldSync's
    // first-seen-void skip, so nothing is voided that was never recorded.
    if (!remote) {
      return { Id: paymentRemoteId } as QboPayment;
    }
    return remote;
  }

  /** Keyed by the COMPOSITE entity id (the base pull flow keys results by it). */
  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, QboPayment>> {
    const result = new Map<string, QboPayment>();
    for (const entityId of ids) {
      const payment = await this.fetchRemote(entityId);
      if (payment) result.set(entityId, payment);
    }
    return result;
  }

  // =================================================================
  // 2. TIMESTAMP + SHOULD SYNC
  // =================================================================

  protected getRemoteUpdatedAt(remote: QboPayment): Date | null {
    return parseQboDate(remote.MetaData?.LastUpdatedTime);
  }

  protected override async shouldSync(
    context: ShouldSyncContext<QboPayment, QboPayment>
  ): Promise<boolean | string> {
    // Push is gated entirely in PaymentSyncerBase.pushToAccounting (origin,
    // documents mode, the payment's plan) — shouldSync only governs the pull.
    const { family, documentRemoteId } = parseQboPaymentSyncEntityId(
      context.entityId
    );

    // Documents-mode gate: inbound payment sync-back is allowed only when the
    // payment's AR/AP family is in `documents` mode (Carbon owns the settled
    // documents). A `journals`/`none` family does not pull payments — a benign
    // skip, like the ownership skip below. An unconfigured integration defaults
    // to documents.
    if (!(await this.isPaymentSyncbackEnabled(family))) {
      return `payment sync-back is disabled: the ${family} family is not in documents mode`;
    }

    // Ownership gate: the pushed document's mapping is the ownership record. No
    // local mapping means the bill/invoice belongs to another Carbon instance
    // or was created directly in QBO — a benign skip, not a failure.
    const docType = family === "ap" ? "bill" : "invoice";
    // Any settled document Carbon owns makes the payment Carbon's: its other
    // lines settle provider-only documents and stay unapplied cash here.
    const settled = context.remoteEntity
      ? getQboPaymentLinkedDocuments(
          context.remoteEntity,
          family === "ap" ? "Bill" : "Invoice"
        ).map((doc) => doc.remoteId)
      : [];
    const candidates = [...new Set([documentRemoteId, ...settled])];
    // A payment Carbon has recorded is Carbon's whatever its first line: a
    // deletion stub carries no lines to look at.
    const owned =
      (await this.mappingService.getEntityId(
        this.provider.id,
        context.entityId,
        "payment"
      )) !== null || (await this.hasDocumentMapping(docType, candidates));
    if (!owned) {
      return `QuickBooks Online ${docType} ${documentRemoteId} has no Carbon mapping — the payment belongs to another Carbon instance or to a ${docType} created directly in QuickBooks Online`;
    }

    // A payment first seen as voided (TotalAmt 0) was never recorded — nothing
    // to void. (QBO has no payment status enum; a void zeroes TotalAmt.)
    if (context.isFirstSync && (context.remoteEntity?.TotalAmt ?? 0) === 0) {
      return "Voided QuickBooks Online payment was never recorded in Carbon — nothing to do";
    }

    return true;
  }

  /** Whether any of the QuickBooks documents has a Carbon mapping, in one read. */
  private async hasDocumentMapping(
    docType: "bill" | "invoice",
    remoteIds: string[]
  ): Promise<boolean> {
    if (remoteIds.length === 0) return false;
    const mapping = await this.database
      .selectFrom("externalIntegrationMapping")
      .select("entityId")
      .where("companyId", "=", this.companyId)
      .where("integration", "=", this.provider.id)
      .where("entityType", "=", docType)
      .where("externalId", "in", remoteIds)
      .executeTakeFirst();
    return mapping !== undefined;
  }

  // =================================================================
  // 3. NORMALIZATION (QBO -> family-agnostic NormalizedPayment)
  // =================================================================

  protected mapToNormalized(
    remote: QboPayment,
    entityId: string
  ): NormalizedPayment {
    return normalizeQboPayment(remote, entityId);
  }

  private async keepsPaymentDetail(): Promise<boolean> {
    return resolvePostingSyncSettings(await this.getIntegrationMetadata())
      .paymentDetail;
  }

  protected override sendsPaymentsWhole(): Promise<boolean> {
    return this.keepsPaymentDetail();
  }

  protected override async readPaymentDetail(
    tx: KyselyTx,
    remote: QboPayment,
    normalized: NormalizedPayment,
    remoteId: string
  ): Promise<{ bankAccount?: string; reference?: string }> {
    if (
      normalized.status !== "settled" ||
      normalized.carbonPaymentId ||
      !(await this.keepsPaymentDetail()) ||
      // Recorded already: its account is not read again.
      (await createMappingService(tx, this.companyId).getEntityId(
        this.provider.id,
        remoteId,
        "payment"
      ))
    ) {
      return {};
    }
    const { account, number } = qboPaymentDetail(remote);
    const reference = number ? { reference: number } : {};
    if (!account) return reference;

    const [defaults, refs] = await Promise.all([
      tx
        .selectFrom("accountDefault")
        .select("bankCashAccount")
        .where("companyId", "=", this.companyId)
        .executeTakeFirst(),
      loadQboAccountRefsById(tx, {
        companyId: this.companyId,
        integration: this.provider.id
      })
    ]);
    const mapped = [...refs]
      .filter(([, ref]) => ref.value === account.value)
      .map(([accountId]) => accountId)
      .sort();
    // Several Carbon accounts may share the QuickBooks account.
    const bankAccount =
      mapped.find((accountId) => accountId === defaults?.bankCashAccount) ??
      mapped[0];
    if (!bankAccount) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `QuickBooks Online recorded this payment in ${account.name ?? `account ${account.value}`}, which no Carbon account is mapped to. Map one to it on the integration settings page, then retry`,
        warning: true,
        metadata: { externalAccountId: account.value }
      });
    }
    return { bankAccount, ...reference };
  }

  // =================================================================
  // 4. PUSH (Phase G — Carbon-born payment → QBO Payment / BillPayment)
  // =================================================================

  /**
   * Push the settled document first when it never reached QuickBooks: one
   * posted before sync was turned on, or one that failed. Without this its
   * payment waited for ever. A document that cannot push parks the payment
   * UNSYNCED_DOCUMENT with the reason, and the reconciler re-drives it once
   * the document maps.
   */
  private async pushSettledDocument(
    context: PaymentPushContext
  ): Promise<string> {
    const label = PAYMENT_TARGET_LABELS[context.targetEntityType];
    const heldFor = await this.goLiveHold(context);
    if (heldFor) {
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        message: `The settled ${label} is dated before ${heldFor}, the day its sync began, so it is not sent on its own. While it is still open, "Send history from go-live date" sends it and this payment follows; otherwise record this payment in QuickBooks Online`,
        warning: true,
        metadata: {
          targetDocumentId: context.targetDocumentId,
          goLiveDate: heldFor
        }
      });
    }
    try {
      return await this.ensureDependencySynced(
        context.targetEntityType,
        context.targetDocumentId
      );
    } catch (error) {
      // Only a document a person must fix parks the payment: a transient or
      // connection failure stays itself, so it fails and is retried as such.
      if (!(error instanceof JournalEntrySyncError) || !error.failure.warning) {
        throw error;
      }
      const reason = error.failure.message;
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        message: `The settled ${label} has not synced to QuickBooks Online and could not be sent now: ${reason}`,
        warning: true,
        metadata: { targetDocumentId: context.targetDocumentId }
      });
    }
  }

  protected override readonly supportsSettlementAdjustments = true;

  /**
   * The go-live date when it holds the settled document back: dated before
   * it, the document is the ledger's already (booked by hand or as an opening
   * balance), and pushing it with the payment would count it twice.
   */
  private async goLiveHold(
    context: PaymentPushContext
  ): Promise<string | null> {
    const table =
      context.targetEntityType === "invoice"
        ? "salesInvoice"
        : context.targetEntityType === "bill"
          ? "purchaseInvoice"
          : null;
    if (!table) return null;
    const [integration, document] = await Promise.all([
      this.database
        .selectFrom("companyIntegration")
        .select("metadata")
        .where("companyId", "=", this.companyId)
        .where("id", "=", this.provider.id)
        .executeTakeFirst(),
      this.database
        .selectFrom(table)
        .select("postingDate")
        .where("companyId", "=", this.companyId)
        .where("id", "=", context.targetDocumentId)
        .executeTakeFirst()
    ]);
    return goLiveHoldDate({
      goLiveDate: syncHoldDate(
        resolvePostingSyncSettings(integration?.metadata),
        DOCUMENT_SYNC_FAMILY[context.targetEntityType]
      ),
      postingDate: toDateString(document?.postingDate)
    });
  }

  /**
   * Send a settlement's discount and write-off as a journal entry against the
   * customer's or vendor's A/R or A/P, which the payment then applies beside
   * the document. QuickBooks payments have no discount or write-off of their
   * own, so cash alone left the document open for the adjusted amount.
   */
  private async pushSettlementAdjustment(
    context: PaymentPushContext,
    counterparty: Qbo.Ref,
    settlement: string,
    retryAttempt: string | undefined
  ): Promise<string> {
    if (context.targetEntityType === "reimbursement") {
      throw new JournalEntrySyncError({
        errorCode: "UNSUPPORTED_REIMBURSEMENT_PAYMENT",
        message:
          "A discount or write-off on a reimbursement payment is not sent to QuickBooks Online: settle the reimbursement in full, or record the adjustment there",
        warning: true,
        metadata: { targetDocumentId: context.targetDocumentId }
      });
    }
    const defaults = await this.database
      .selectFrom("accountDefault")
      .select([
        "receivablesAccount",
        "payablesAccount",
        "customerPaymentDiscountAccount",
        "customerWriteOffAccount",
        "supplierPaymentDiscountAccount",
        "supplierWriteOffAccount"
      ])
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();
    const carbonAccounts =
      context.family === "ar"
        ? {
            control: defaults?.receivablesAccount,
            discount: defaults?.customerPaymentDiscountAccount,
            writeOff: defaults?.customerWriteOffAccount
          }
        : {
            control: defaults?.payablesAccount,
            discount: defaults?.supplierPaymentDiscountAccount,
            writeOff: defaults?.supplierWriteOffAccount
          };
    const refs = await this.getAccountRefsById();
    const needed: Array<["control" | "discount" | "writeOff", string]> = [
      ["control", "receivables or payables"],
      ...(context.discount > 0
        ? [["discount", "payment discount"] as ["discount", string]]
        : []),
      ...(context.writeOff > 0
        ? [["writeOff", "write-off"] as ["writeOff", string]]
        : [])
    ];
    const unmapped = needed.filter(([role]) => {
      const id = carbonAccounts[role];
      return !id || !refs.has(id);
    });
    if (unmapped.length > 0) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `The ${unmapped
          .map(([, label]) => label)
          .join(
            " and "
          )} account is not mapped to a QuickBooks Online account — map it on the integration settings page, then retry`,
        warning: true,
        metadata: { accountIds: unmapped.map(([role]) => carbonAccounts[role]) }
      });
    }
    const refOf = (role: "control" | "discount" | "writeOff") => {
      const id = carbonAccounts[role];
      return id ? (refs.get(id) ?? null) : null;
    };
    const key = this.createKey(`${settlement}:adjustment`, "payment");
    const created = await this.qboProvider.createJournalEntry(
      qboSettlementAdjustmentEntry({
        family: context.family,
        discount: context.discount,
        writeOff: context.writeOff,
        accounts: {
          control: refOf("control")!,
          discount: refOf("discount"),
          writeOff: refOf("writeOff")
        },
        counterparty,
        date: context.paidDate,
        note: `Carbon payment ${context.reference ?? context.carbonPaymentId}: discount and write-off`
      }),
      key,
      qboCreateRetry(
        retryAttempt === undefined
          ? undefined
          : this.createKey(
              `${settlement}:adjustment:attempt:${retryAttempt}`,
              "payment"
            ),
        { refresh: false }
      )
    );
    return created.Id;
  }

  /**
   * Create one QBO payment document for the settled documents. Resolves each
   * document's QBO id, pushing one that never reached QuickBooks first
   * (`pushSettledDocument`), the counterparty ref (QBO requires CustomerRef on
   * a Payment / VendorRef on a BillPayment), and the bank account's QBO ref
   * from the mappings. A missing counterparty mapping → UNSYNCED_DOCUMENT
   * Warning (sync the dependency first); a missing bank ref → UNMAPPED_ACCOUNTS
   * Warning (map it on the integration settings page). AP → POST /billpayment,
   * AR → POST /payment; each links its `Amount` to the Bill/Invoice via
   * LinkedTxn. Returns the created id + the composite mapping id.
   */
  protected override async pushRemotePayment(
    context: PaymentPushContext,
    others: PaymentPushContext[] = []
  ): Promise<{
    remoteId: string;
    compositeEntityId: string;
    metadata?: Record<string, unknown>;
  }> {
    // An employee reimbursement IS a QBO Bill (see entities/reimbursement.ts),
    // so a BillPayment with `LinkedTxn.TxnType: "Bill"` settles it unchanged —
    // only the MAPPING entityType differs, because its remote id is stored
    // under `reimbursement`.
    const settledDocuments = [context, ...others];
    const linked = await this.mappingService.getByEntities(
      context.targetEntityType,
      settledDocuments.map((settled) => settled.targetDocumentId),
      this.provider.id
    );
    const documents: { remoteId: string; cash: number; adjustment: number }[] =
      [];
    for (const settled of settledDocuments) {
      // Documents sent as one payment share an entity type: a reimbursement
      // is always sent on its own.
      const mapping =
        settled.targetEntityType === context.targetEntityType
          ? linked.get(settled.targetDocumentId)
          : undefined;
      documents.push({
        remoteId:
          mapping?.externalId ?? (await this.pushSettledDocument(settled)),
        cash: settled.amount,
        adjustment: round(settled.discount + settled.writeOff)
      });
    }
    const documentRemoteId = documents[0]!.remoteId;
    const total = (pick: (settled: PaymentPushContext) => number) =>
      round([context, ...others].reduce((sum, one) => sum + pick(one), 0));
    const cash = total((one) => one.amount);

    const bankRef = (await this.getAccountRefsById()).get(
      context.bankAccountId
    );
    if (!bankRef) {
      const account = await findCompanyAccount(this.database, {
        companyId: this.companyId,
        accountId: context.bankAccountId
      });
      const named = account
        ? ` ${[account.number, account.name].filter(Boolean).join(" ")}`
        : "";
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `The payment's bank or cash account${named} is not mapped to a QuickBooks Online account. Map it on the integration settings page, then retry`,
        warning: true,
        metadata: { bankAccountId: context.bankAccountId }
      });
    }

    // QBO requires the counterparty ref (CustomerRef on a Payment, VendorRef on
    // a BillPayment); it is NOT inferable from the LinkedTxn alone.
    const counterpartyRef = await this.resolveCounterpartyRef(context);
    const settlement =
      others.length > 0
        ? context.carbonPaymentId
        : `${context.carbonPaymentId}:${context.targetDocumentId}`;
    const key = this.createKey(settlement, "payment");
    // A payment does not change once posted, so a replay is already current.
    const attempt = this.attemptOf(context.carbonPaymentId);
    const retry = qboCreateRetry(
      attempt === undefined
        ? undefined
        : this.createKey(`${settlement}:attempt:${attempt}`, "payment"),
      { refresh: false }
    );

    const adjusted = documents.some((document) => document.adjustment > 0);
    const adjustmentEntryId = adjusted
      ? await this.pushSettlementAdjustment(
          {
            ...context,
            discount: total((one) => one.discount),
            writeOff: total((one) => one.writeOff)
          },
          counterpartyRef,
          settlement,
          attempt
        )
      : null;
    const lines = qboSettlementPaymentLines({
      documents,
      documentType: context.family === "ap" ? "Bill" : "Invoice",
      adjustmentEntryId
    });
    const metadata = adjustmentEntryId
      ? { [ADJUSTMENT_ENTRY_KEY]: adjustmentEntryId }
      : undefined;

    const number = context.reference?.trim();
    // QuickBooks refuses a longer one, and a cut one would be a wrong number.
    const sentNumber =
      number &&
      number.length <= QBO_DOC_NUMBER_MAX_LENGTH &&
      (await this.keepsPaymentDetail())
        ? number
        : null;

    const create = async () => {
      if (context.family === "ap") {
        // VERIFY (QBO sandbox): a bank-cleared BillPayment uses PayType "Check"
        // with CheckPayment.BankAccountRef; confirm this is accepted for a plain
        // bank disbursement (vs "CreditCard"/other) and that BankAccountRef takes
        // the Account id value.
        const remoteId = await this.qboProvider.createBillPayment(
          {
            VendorRef: counterpartyRef,
            TotalAmt: cash,
            TxnDate: context.paidDate,
            PayType: "Check",
            CheckPayment: { BankAccountRef: bankRef },
            ...(sentNumber ? { DocNumber: sentNumber } : {}),
            Line: lines,
            PrivateNote: carbonPaymentNote(context.carbonPaymentId)
          },
          key,
          retry
        );
        return {
          remoteId,
          compositeEntityId: getQboBillPaymentSyncEntityId(
            documentRemoteId,
            remoteId
          ),
          metadata
        };
      }

      // VERIFY (QBO sandbox): a Payment deposits to DepositToAccountRef (the
      // Account id value); confirm the receipt lands in the mapped bank account.
      const remoteId = await this.qboProvider.createPayment(
        {
          CustomerRef: counterpartyRef,
          TotalAmt: cash,
          TxnDate: context.paidDate,
          DepositToAccountRef: bankRef,
          ...(sentNumber ? { PaymentRefNum: sentNumber } : {}),
          Line: lines,
          PrivateNote: carbonPaymentNote(context.carbonPaymentId)
        },
        key,
        retry
      );
      return {
        remoteId,
        compositeEntityId: getQboPaymentSyncEntityId(
          documentRemoteId,
          remoteId
        ),
        metadata
      };
    };

    try {
      return await create();
    } catch (error) {
      // Applied by nothing, the entry would be an open credit on the customer
      // or vendor. QuickBooks refuses to delete one a landed payment applies.
      if (adjustmentEntryId) {
        await this.qboProvider
          .removeTransaction("journalentry", adjustmentEntryId)
          .catch((removeError) =>
            logger.warning("Failed to remove an unapplied adjustment entry", {
              companyId: this.companyId,
              adjustmentEntryId,
              error: removeError
            })
          );
      }
      throw error;
    }
  }

  /**
   * Resolve the settled document's counterparty as a QBO ref: the Carbon
   * salesInvoice.customerId (AR) / purchaseInvoice.supplierId (AP), then that
   * entity's QBO mapping. A missing customer/supplier or an unsynced one →
   * UNSYNCED_DOCUMENT Warning (a dependency-ordering issue the operator fixes by
   * syncing the master record).
   */
  private async resolveCounterpartyRef(
    context: PaymentPushContext
  ): Promise<Qbo.Ref> {
    // A reimbursement's counterparty is the EMPLOYEE, whose provider-side
    // Vendor is linked under `employeeVendor` — not `vendor`, which holds
    // Carbon supplier ids. The reimbursement syncer creates and links it, so a
    // missing link means the document has not synced yet.
    if (context.targetEntityType === "reimbursement") {
      const reimbursement = await this.database
        .selectFrom("reimbursement")
        .select("employeeId")
        .where("id", "=", context.targetDocumentId)
        .where("companyId", "=", this.companyId)
        .executeTakeFirst();
      const employeeVendorRemoteId = reimbursement?.employeeId
        ? await this.mappingService.getExternalId(
            EMPLOYEE_VENDOR_ENTITY_TYPE,
            reimbursement.employeeId,
            this.provider.id
          )
        : null;
      if (!employeeVendorRemoteId) {
        throw new JournalEntrySyncError({
          errorCode: "UNSYNCED_DOCUMENT",
          message:
            "The reimbursement's employee has no QuickBooks Online vendor yet — sync the reimbursement, then retry the payment",
          warning: true,
          metadata: { targetDocumentId: context.targetDocumentId }
        });
      }
      return { value: employeeVendorRemoteId };
    }

    const counterpartyId =
      context.family === "ar"
        ? ((
            await this.database
              .selectFrom("salesInvoice")
              .select("customerId")
              .where("id", "=", context.targetDocumentId)
              .where("companyId", "=", this.companyId)
              .executeTakeFirst()
          )?.customerId ?? null)
        : ((
            await this.database
              .selectFrom("purchaseInvoice")
              .select("supplierId")
              .where("id", "=", context.targetDocumentId)
              .where("companyId", "=", this.companyId)
              .executeTakeFirst()
          )?.supplierId ?? null);

    if (!counterpartyId) {
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        message: `The settled ${
          context.family === "ar" ? "sales invoice" : "purchase invoice"
        } ${context.targetDocumentId} has no ${
          context.family === "ar" ? "customer" : "supplier"
        } — cannot record the payment's counterparty in QuickBooks Online`,
        warning: true,
        metadata: { targetDocumentId: context.targetDocumentId }
      });
    }

    const counterpartyRemoteId = await this.mappingService.getExternalId(
      context.family === "ar" ? "customer" : "vendor",
      counterpartyId,
      this.provider.id
    );
    if (!counterpartyRemoteId) {
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        message: `The payment's ${
          context.family === "ar" ? "customer" : "supplier"
        } has not synced to QuickBooks Online yet — sync it, then retry the payment`,
        warning: true,
        metadata: { counterpartyId }
      });
    }

    return { value: counterpartyRemoteId };
  }
}

/** Payment mapping metadata key holding the adjustment entry's QuickBooks id. */
const ADJUSTMENT_ENTRY_KEY = "qboAdjustmentEntryId";

/**
 * The QuickBooks journal entry carrying a settlement's discount and write-off:
 * on A/R the discount and write-off accounts are debited and the customer's
 * receivable credited; on A/P the payable is debited and the accounts
 * credited. Applied in the payment beside the document, it closes the
 * document for the cash plus the adjustment, as Carbon's settlement does.
 */
export function qboSettlementAdjustmentEntry(args: {
  family: "ar" | "ap";
  discount: number;
  writeOff: number;
  accounts: {
    control: Qbo.Ref;
    discount: Qbo.Ref | null;
    writeOff: Qbo.Ref | null;
  };
  counterparty: Qbo.Ref;
  date: string;
  note: string;
}): QboCreatePayload<Qbo.JournalEntry> {
  const toAccounts = args.family === "ar" ? "Debit" : "Credit";
  const toControl = args.family === "ar" ? "Credit" : "Debit";
  const line = (
    amount: number,
    postingType: "Debit" | "Credit",
    account: Qbo.Ref,
    description: string,
    entity?: Qbo.JournalEntryLineDetail["Entity"]
  ): Qbo.JournalEntryLine => ({
    Description: description,
    Amount: round(amount),
    DetailType: "JournalEntryLineDetail",
    JournalEntryLineDetail: {
      PostingType: postingType,
      AccountRef: account,
      ...(entity ? { Entity: entity } : {})
    }
  });
  return {
    TxnDate: args.date,
    PrivateNote: args.note,
    Line: [
      ...(args.discount > 0 && args.accounts.discount
        ? [
            line(
              args.discount,
              toAccounts,
              args.accounts.discount,
              "Payment discount"
            )
          ]
        : []),
      ...(args.writeOff > 0 && args.accounts.writeOff
        ? [line(args.writeOff, toAccounts, args.accounts.writeOff, "Write-off")]
        : []),
      line(
        args.discount + args.writeOff,
        toControl,
        args.accounts.control,
        "Settled by payment",
        {
          Type: args.family === "ar" ? "Customer" : "Vendor",
          EntityRef: args.counterparty
        }
      )
    ]
  };
}

/**
 * The lines of a QuickBooks payment: each settled document for its cash plus
 * its adjustment, and the adjustment entry for all of them, so the payment's
 * total stays the cash that moved.
 */
export function qboSettlementPaymentLines(args: {
  documents: { remoteId: string; cash: number; adjustment: number }[];
  documentType: "Invoice" | "Bill";
  adjustmentEntryId: string | null;
}): Qbo.PaymentLine[] {
  const { adjustmentEntryId } = args;
  return [
    ...args.documents.map((document) => ({
      Amount: round(
        document.cash + (adjustmentEntryId ? document.adjustment : 0)
      ),
      LinkedTxn: [{ TxnId: document.remoteId, TxnType: args.documentType }]
    })),
    ...(adjustmentEntryId
      ? [
          {
            Amount: round(
              args.documents.reduce((sum, one) => sum + one.adjustment, 0)
            ),
            LinkedTxn: [{ TxnId: adjustmentEntryId, TxnType: "JournalEntry" }]
          }
        ]
      : [])
  ];
}

/**
 * The go-live date when a document dated before it is held back, else null.
 * A document with no posting date is not held.
 */
export function goLiveHoldDate(args: {
  goLiveDate: string | null;
  postingDate: string | null;
}): string | null {
  if (!args.goLiveDate || !args.postingDate) return null;
  const goLive = args.goLiveDate.slice(0, 10);
  return args.postingDate.slice(0, 10) < goLive ? goLive : null;
}

/** A DATE column: node-postgres decodes it as a YYYY-MM-DD string. */
function toDateString(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 10) : null;
}

const CARBON_PAYMENT_NOTE = /^Carbon payment (\S+)/;

/** The note a QuickBooks payment Carbon makes carries. */
export function carbonPaymentNote(carbonPaymentId: string): string {
  return `Carbon payment ${carbonPaymentId}`;
}

/** The Carbon payment a QuickBooks payment was made from, by its note. */
export function carbonPaymentIdFromNote(
  note: string | undefined
): string | null {
  return note?.match(CARBON_PAYMENT_NOTE)?.[1] ?? null;
}
