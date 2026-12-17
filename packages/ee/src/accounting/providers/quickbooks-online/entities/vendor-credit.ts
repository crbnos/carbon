// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import {
  loadMemoRecoverableShare,
  planMemoRecoverableLines
} from "../../../core/bill-tax-plan";
import {
  createMappingService,
  type ExternalIntegrationMapping
} from "../../../core/external-mapping";
import { JournalEntrySyncError } from "../../../core/posting";
import {
  getTaxCodeMappings,
  loadReverseChargeCodeIds
} from "../../../core/tax-mapping";
import {
  BaseEntitySyncer,
  type BatchSyncResult,
  type ShouldSyncContext,
  type SyncResult
} from "../../../core/types";
import { parseQboDate, type Qbo, type QboCreatePayload } from "../models";
import {
  buildQboRequestId,
  type QboProvider,
  type QboVendorCreditApplicationPayload,
  qboCreateRetry
} from "../provider";
import {
  QBO_MEMO_INCREASER_SKIP_REASON,
  qboMemoApplicationAmount,
  qboMemoApplicationSkipReason,
  qboMemoCurrencyFields,
  qboMemoStatusSkipReason,
  readQboAppliedSettlementIds,
  readQboMemoApplication,
  recordQboMemoApplication
} from "./credit-memo";
import {
  buildQboTxnTaxDetail,
  isQboUsCompany,
  loadQboInvoiceTaxCatalog,
  type QboInvoiceTaxCatalog,
  type QboTaxCodeMappings,
  QboTaxContext,
  resolveQboPurchaseTaxLines
} from "./invoice-tax";
import {
  loadQboMemoSources,
  type QboMemoSettlementRow,
  type QboMemoSource,
  qboMemoHasTax,
  qboMemoNetAmount
} from "./memo-source";
import {
  assertQboKeepsCurrency,
  buildQboDocNumberFields,
  loadQboAccountRefsById,
  type QboWriteOmit
} from "./shared";
import { mergeQboBatchResults, pushQboVoids } from "./void";

/**
 * QboVendorCreditSyncer — a posted Carbon SUPPLIER `memo` → a QuickBooks
 * Online `VendorCredit` (push-only; entityType "supplierCredit"), plus one
 * zero-cash `BillPayment` per `invoiceSettlement` that applies it.
 *
 * The AP side is the clean one: a `VendorCredit` line is
 * `AccountBasedExpenseLineDetail` with an `AccountRef`, so the memo's reason
 * account maps straight through and NONE of the credit-reason-item machinery
 * the AR side needs applies here.
 *
 * `APAccountRef` is set explicitly when the company's payables account is
 * mapped — Intuit recommends it to avoid errors when the credit is later
 * related to a BillPayment. It is omitted rather than fatal when unmapped:
 * QBO then defaults to the company's own A/P account, which is the same
 * account, so refusing the push would block a correct document over a
 * recommendation.
 *
 * **v1 covers the REDUCER only** (supplier + Debit). A supplier + Credit memo
 * INCREASES the payable and is skipped WITH a reason, so the operation closes
 * `Skipped` (truthful ledger) rather than pushing something malformed.
 */

/**
 * Why this memo is NOT pushable as a QBO VendorCredit, or null when it is.
 * Pure — this is what `shouldSync` returns.
 */
export function qboVendorCreditSkipReason(memo: QboMemoSource): string | null {
  if (!memo.supplierId) {
    return `Memo ${memo.memoId} is not a supplier memo — a customer memo pushes as a credit memo`;
  }
  const statusReason = qboMemoStatusSkipReason(memo);
  if (statusReason) return statusReason;
  if (memo.direction !== "Debit") {
    return `${QBO_MEMO_INCREASER_SKIP_REASON}: memo ${memo.memoId} is a supplier + Credit memo, which INCREASES the payable. QuickBooks Online has no document for it; its journal is sent when debit memos are turned on in the posting settings`;
  }
  return qboMemoApplicationSkipReason(memo);
}

/** How a vendor credit's tax goes out, outside the US. */
export type QboVendorCreditTax = {
  lines: Array<{ amount: number; taxCodeRef: Qbo.Ref }>;
  txnTaxDetail: Qbo.TxnTaxDetail | undefined;
};

/**
 * The tax of a supplier memo with tax, outside the US. The posting moved only
 * the recoverable share of the tax through Tax Paid and left the rest in the
 * reason account, so the memo splits like a bill leg
 * (`planMemoRecoverableLines`, shared with Xero): the recoverable net at the
 * mapped purchase code with the recoverable tax, the rest at the company's
 * non-taxable code. `recoverableShare` is 0..1. Pure — exported for tests.
 */
export function resolveQboVendorCreditTax(args: {
  memo: QboMemoSource;
  recoverableShare: number;
  catalog: QboInvoiceTaxCatalog;
  mappings: QboTaxCodeMappings;
}): QboVendorCreditTax {
  const { memo } = args;
  const { decimalPlaces } = qboMemoNetAmount(memo);
  const lines = planMemoRecoverableLines({
    memo: {
      id: memo.id,
      label: `memo ${memo.memoId}`,
      amount: memo.amount,
      taxAmount: memo.taxAmount,
      taxCodeId: memo.taxCodeId
    },
    share: args.recoverableShare,
    decimalPlaces
  });
  const parts = resolveQboPurchaseTaxLines({
    documentId: memo.id,
    lines,
    decimalPlaces,
    catalog: args.catalog,
    mappings: args.mappings
  });
  return {
    lines: parts.map((part) => ({
      amount: part.line.amount,
      taxCodeRef: part.codeRef
    })),
    txnTaxDetail: buildQboTxnTaxDetail(
      parts.map((part) => ({
        rate: part.rate,
        netAmount: part.line.amount,
        taxAmount: part.line.tax?.taxAmount ?? 0
      })),
      decimalPlaces
    )
  };
}

/**
 * Build the QBO VendorCredit create payload. Pure — exported for tests. ONE
 * account-coded line carrying the memo's whole amount against its reason
 * account; a memo with tax outside the US sends its tax lines instead, all on
 * the reason account.
 */
export function buildQboVendorCreditPayload(args: {
  memo: QboMemoSource;
  vendorRef: Qbo.Ref;
  reasonAccountRef: Qbo.Ref;
  apAccountRef?: Qbo.Ref;
  baseCurrencyCode: string;
  tax?: QboVendorCreditTax;
}): QboCreatePayload<Qbo.VendorCredit> {
  const { memo, tax } = args;
  const docNumber = buildQboDocNumberFields(
    memo.memoId,
    memo.reference ? `Ref ${memo.reference}` : undefined
  );
  const description = memo.notes ?? memo.reference ?? undefined;

  return {
    DocNumber: docNumber.DocNumber,
    PrivateNote: docNumber.PrivateNote,
    TxnDate: memo.postingDate ?? memo.memoDate,
    VendorRef: args.vendorRef,
    ...(args.apAccountRef ? { APAccountRef: args.apAccountRef } : {}),
    // QBO quotes company base per document currency, reciprocal to Carbon.
    ...qboMemoCurrencyFields(memo, args.baseCurrencyCode),
    ...(tax
      ? {
          GlobalTaxCalculation: "TaxExcluded" as const,
          ...(tax.txnTaxDetail ? { TxnTaxDetail: tax.txnTaxDetail } : {})
        }
      : {}),
    Line: (tax?.lines ?? [{ amount: memo.amount, taxCodeRef: undefined }]).map(
      (line) => ({
        Amount: line.amount,
        ...(description ? { Description: description } : {}),
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: {
          AccountRef: args.reasonAccountRef,
          ...(line.taxCodeRef ? { TaxCodeRef: line.taxCodeRef } : {})
        }
      })
    )
  };
}

/**
 * Build the zero-cash `BillPayment` that applies ONE settlement of a vendor
 * credit to its bill. Pure — exported for tests. QBO requires `PayType` and a
 * bank account even at zero cash, so the caller resolves those first.
 */
export function buildQboVendorCreditApplicationPayload(args: {
  memo: QboMemoSource;
  settlement: QboMemoSettlementRow;
  vendorRef: Qbo.Ref;
  bankRef: Qbo.Ref;
  billRemoteId: string;
  vendorCreditRemoteId: string;
  baseCurrencyCode: string;
}): QboVendorCreditApplicationPayload {
  // DOCUMENT-currency principal, never the base-currency `appliedAmount`.
  const amount = qboMemoApplicationAmount(args.memo, args.settlement);

  return {
    VendorRef: args.vendorRef,
    TotalAmt: 0,
    TxnDate: args.settlement.appliedDate,
    PayType: "Check",
    CheckPayment: { BankAccountRef: args.bankRef },
    ...qboMemoCurrencyFields(args.memo, args.baseCurrencyCode),
    Line: [
      {
        Amount: amount,
        LinkedTxn: [{ TxnId: args.billRemoteId, TxnType: "Bill" }]
      },
      {
        Amount: amount,
        LinkedTxn: [
          { TxnId: args.vendorCreditRemoteId, TxnType: "VendorCredit" }
        ]
      }
    ]
  };
}

export class QboVendorCreditSyncer extends BaseEntitySyncer<
  QboMemoSource,
  Qbo.VendorCredit,
  QboWriteOmit
> {
  private accountRefsByIdPromise?: Promise<Map<string, Qbo.Ref>>;
  private accountDefaultsPromise?: Promise<{
    payablesAccount: string;
    bankCashAccount: string;
  } | null>;
  private baseCurrencyCodePromise?: Promise<string>;
  private readonly taxContext = new QboTaxContext({
    catalog: () => loadQboInvoiceTaxCatalog(this.qboProvider),
    mappings: () =>
      getTaxCodeMappings(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      })
  });
  private remoteMetaById = new Map<
    string,
    { syncToken?: string; lastUpdatedTime?: string }
  >();
  /** Settlement ids applied during THIS push, flushed by linkEntities. */
  private appliedSettlementIds = new Map<string, string[]>();

  private get qboProvider(): QboProvider {
    return this.provider as QboProvider;
  }

  // A synced supplierCredit voided in Carbon is removed in QuickBooks, not pushed again.
  override async pushToAccounting(entityId: string): Promise<SyncResult> {
    if (this.config.enabled) {
      const voids = await this.pushVoids([entityId]);
      if (voids.results[0]) return voids.results[0];
    }
    return super.pushToAccounting(entityId);
  }

  override async pushBatchToAccounting(
    entityIds: string[]
  ): Promise<BatchSyncResult> {
    if (!this.config.enabled) return super.pushBatchToAccounting(entityIds);
    const voids = await this.pushVoids(entityIds);
    const rest =
      voids.remaining.length > 0
        ? await super.pushBatchToAccounting(voids.remaining)
        : null;
    return mergeQboBatchResults(voids.results, rest);
  }

  private pushVoids(entityIds: string[]) {
    return pushQboVoids({
      database: this.database,
      companyId: this.companyId,
      providerId: this.provider.id,
      entityType: "supplierCredit",
      entityIds,
      removeRemote: (remoteId) =>
        this.qboProvider.removeTransaction("vendorcredit", remoteId)
    });
  }

  private rememberRemoteEntity(
    remote: Pick<Qbo.VendorCredit, "Id" | "SyncToken" | "MetaData"> | null
  ): void {
    if (!remote?.Id) return;
    this.remoteMetaById.set(remote.Id, {
      syncToken: remote.SyncToken,
      lastUpdatedTime: remote.MetaData?.LastUpdatedTime
    });
  }

  private getAccountRefsById(): Promise<Map<string, Qbo.Ref>> {
    if (!this.accountRefsByIdPromise) {
      this.accountRefsByIdPromise = loadQboAccountRefsById(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      });
    }
    return this.accountRefsByIdPromise;
  }

  /** `accountDefault` — the payables control and the bank/cash account. */
  private getAccountDefaults(): Promise<{
    payablesAccount: string;
    bankCashAccount: string;
  } | null> {
    if (!this.accountDefaultsPromise) {
      this.accountDefaultsPromise = (async () => {
        const defaults = await this.database
          .selectFrom("accountDefault")
          .select(["payablesAccount", "bankCashAccount"])
          .where("companyId", "=", this.companyId)
          .executeTakeFirst();
        return defaults ?? null;
      })();
    }
    return this.accountDefaultsPromise;
  }

  /**
   * The memo's tax, resolved before any dependency is pushed. Undefined for a
   * memo without tax, for a Reverse Charge memo (tax-neutral in Phase 1) and
   * for a US company (QuickBooks US has no purchase tax): all go out as
   * before.
   */
  private async resolveTax(
    local: QboMemoSource
  ): Promise<QboVendorCreditTax | undefined> {
    if (!qboMemoHasTax(local)) return undefined;
    if (
      local.taxCodeId &&
      (
        await loadReverseChargeCodeIds(this.database, {
          companyId: this.companyId,
          taxCodeIds: [local.taxCodeId]
        })
      ).has(local.taxCodeId)
    ) {
      return undefined;
    }
    const catalog = await this.taxContext.catalog(local.id);
    if (isQboUsCompany(catalog)) return undefined;
    const mappings = await this.taxContext.mappings(local.id);
    return resolveQboVendorCreditTax({
      memo: local,
      recoverableShare: await loadMemoRecoverableShare(this.database, {
        companyId: this.companyId,
        memo: local
      }),
      catalog,
      mappings
    });
  }

  private getBaseCurrencyCode(): Promise<string> {
    if (!this.baseCurrencyCodePromise) {
      this.baseCurrencyCodePromise = (async () => {
        const company = await this.database
          .selectFrom("company")
          .select("baseCurrencyCode")
          .where("id", "=", this.companyId)
          .executeTakeFirst();
        if (!company?.baseCurrencyCode) {
          throw new Error(
            `Company ${this.companyId} has no base currency — required to decide whether a vendor credit is a foreign-currency document`
          );
        }
        return company.baseCurrencyCode;
      })();
    }
    return this.baseCurrencyCodePromise;
  }

  // =================================================================
  // 1. ID MAPPING — record SyncToken + the applied settlement ids
  // =================================================================

  protected override async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date,
    lastSyncedAt?: string
  ): Promise<void> {
    const seen = this.remoteMetaById.get(remoteId);
    const applied = this.appliedSettlementIds.get(localId) ?? [];
    const txMappingService = createMappingService(tx, this.companyId);
    await txMappingService.link(
      this.entityType,
      localId,
      this.provider.id,
      remoteId,
      {
        remoteUpdatedAt:
          remoteUpdatedAt ?? parseQboDate(seen?.lastUpdatedTime) ?? undefined,
        lastSyncedAt,
        metadata: {
          ...(seen?.syncToken !== undefined
            ? { syncToken: seen.syncToken }
            : {}),
          ...(applied.length > 0 ? { appliedSettlementIds: applied } : {})
        }
      }
    );
  }

  protected getRemoteUpdatedAt(remote: Qbo.VendorCredit): Date | null {
    return parseQboDate(remote.MetaData?.LastUpdatedTime);
  }

  // =================================================================
  // 2. LOCAL / REMOTE FETCH
  // =================================================================

  async fetchLocal(id: string): Promise<QboMemoSource | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, QboMemoSource>> {
    return loadQboMemoSources(this.database, {
      companyId: this.companyId,
      ids,
      party: "supplier"
    });
  }

  async fetchRemote(id: string): Promise<Qbo.VendorCredit | null> {
    const vendorCredit = await this.qboProvider.getVendorCredit(id);
    this.rememberRemoteEntity(vendorCredit);
    return vendorCredit;
  }

  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, Qbo.VendorCredit>> {
    const result = new Map<string, Qbo.VendorCredit>();
    for (const id of ids) {
      const vendorCredit = await this.fetchRemote(id);
      if (vendorCredit) result.set(vendorCredit.Id, vendorCredit);
    }
    return result;
  }

  // =================================================================
  // 3. SHOULD SYNC — party, posted status, and the v1 increaser skip
  // =================================================================

  protected override shouldSync(
    context: ShouldSyncContext<QboMemoSource, Qbo.VendorCredit>
  ): boolean | string {
    if (context.direction === "pull") {
      return "Vendor credits are push-only — QuickBooks Online vendor credits are not pulled into Carbon";
    }
    if (!context.localEntity) return true;
    return qboVendorCreditSkipReason(context.localEntity) ?? true;
  }

  // =================================================================
  // 4. TRANSFORMATION (Carbon -> QBO)
  // =================================================================

  protected async mapToRemote(
    local: QboMemoSource
  ): Promise<QboCreatePayload<Qbo.VendorCredit>> {
    await assertQboKeepsCurrency(this.qboProvider, {
      currencyCode: local.currencyCode,
      subject: `supplier credit ${local.memoId}`
    });
    if (!local.supplierId) {
      throw new Error(
        `Cannot sync memo ${local.memoId}: no supplier linked to this vendor credit`
      );
    }

    const tax = await this.resolveTax(local);

    // JIT dependency: vendor before the document
    let vendorRemoteId = await this.mappingService.getExternalId(
      "vendor",
      local.supplierId,
      this.provider.id
    );
    if (!vendorRemoteId) {
      vendorRemoteId = await this.ensureDependencySynced(
        "vendor",
        local.supplierId
      );
    }
    if (!vendorRemoteId) {
      throw new Error(
        `Cannot sync memo ${local.memoId}: supplier not synced to QuickBooks Online`
      );
    }

    if (!local.reasonAccount) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `Cannot sync memo ${local.memoId}: it has no reason account. Post the memo, then retry.`,
        warning: true,
        metadata: { memoId: local.id }
      });
    }

    const accountRefsById = await this.getAccountRefsById();
    const reasonAccountRef = accountRefsById.get(local.reasonAccount);
    if (!reasonAccountRef) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `Cannot sync memo ${local.memoId}: its reason account has no QuickBooks Online account mapping. Map the account on the integration settings page, then retry.`,
        warning: true,
        metadata: {
          memoId: local.id,
          unmappedAccountIds: [local.reasonAccount]
        }
      });
    }

    const defaults = await this.getAccountDefaults();
    const apAccountRef = defaults?.payablesAccount
      ? accountRefsById.get(defaults.payablesAccount)
      : undefined;

    return buildQboVendorCreditPayload({
      memo: local,
      vendorRef: { value: vendorRemoteId },
      reasonAccountRef,
      apAccountRef,
      baseCurrencyCode: await this.getBaseCurrencyCode(),
      tax
    });
  }

  // =================================================================
  // 5. PUSH-ONLY
  // =================================================================

  protected async mapToLocal(): Promise<Partial<QboMemoSource>> {
    throw new Error(
      "Vendor credits are push-only. Cannot map a QuickBooks Online vendor credit to Carbon."
    );
  }

  protected async upsertLocal(): Promise<string> {
    throw new Error(
      "Vendor credits are push-only. Cannot upsert locally from QuickBooks Online."
    );
  }

  // =================================================================
  // 6. UPSERT REMOTE — create once, then apply the outstanding settlements
  // =================================================================

  protected async upsertRemote(
    data: QboCreatePayload<Qbo.VendorCredit>,
    localId: string
  ): Promise<string> {
    const mapping = await this.mappingService.getByEntity(
      this.entityType,
      localId,
      this.provider.id
    );

    let remoteId = mapping?.externalId ?? null;
    if (!remoteId) {
      // The "vendorCredit" / "vendorCreditApply" operation strings are FROZEN,
      // not a missed rename: they are hashed into QuickBooks' own `RequestId`,
      // the token QBO dedupes on. Renaming them to match Carbon's entity type
      // would change the hash, so a document created before the rename and
      // retried after it would present a new RequestId and QBO would create a
      // SECOND VendorCredit.
      const created = await this.qboProvider.createVendorCredit(
        data,
        buildQboRequestId(this.companyId, "vendorCredit", localId),
        qboCreateRetry(this.attemptCreateKey(localId, "vendorCredit"), {
          refresh: false
        })
      );
      if (!created?.Id) {
        throw new Error(
          "QuickBooks Online returned no VendorCredit Id for this memo"
        );
      }
      this.rememberRemoteEntity(created);
      remoteId = created.Id;
    }

    await this.applySettlements(localId, remoteId, data.VendorRef, mapping);

    return remoteId;
  }

  /**
   * One zero-cash `BillPayment` per NOT-YET-APPLIED settlement. QBO requires a
   * `PayType` AND a bank account even when no cash moves, so the company's
   * configured bank/cash account (`accountDefault.bankCashAccount`) must be set
   * AND mapped — both misses fail with the reason, never a guessed account.
   */
  private async applySettlements(
    localId: string,
    remoteId: string,
    vendorRef: Qbo.Ref,
    mapping: ExternalIntegrationMapping | null
  ): Promise<void> {
    const local = await this.fetchLocal(localId);
    if (!local) return;

    const alreadyApplied = new Set(readQboAppliedSettlementIds(mapping));
    const applied = [...alreadyApplied];

    const pending = local.settlements.filter(
      (settlement) =>
        !alreadyApplied.has(settlement.id) && settlement.targetPurchaseInvoiceId
    );
    if (pending.length === 0) {
      this.appliedSettlementIds.set(localId, applied);
      return;
    }

    const bankRef = await this.resolveBankAccountRef(local);
    // The application must carry the SAME currency and rate as the vendor
    // credit it applies — see qboMemoCurrencyFields.
    const baseCurrencyCode = await this.getBaseCurrencyCode();

    for (const settlement of pending) {
      // Durable, per settlement — see recordQboMemoApplication. A failure on
      // application k must not make the retry re-apply application 1.
      const covered = await readQboMemoApplication({
        mapping: this.mappingService,
        integration: this.provider.id,
        memoId: local.id,
        settlementId: settlement.id
      });
      if (covered) {
        applied.push(settlement.id);
        continue;
      }

      const billRemoteId = await this.mappingService.getExternalId(
        "bill",
        settlement.targetPurchaseInvoiceId!,
        this.provider.id
      );
      if (!billRemoteId) {
        throw new JournalEntrySyncError({
          errorCode: "UNSYNCED_DOCUMENT",
          message: `Memo ${local.memoId} is applied to a purchase invoice that has not synced to QuickBooks Online yet — sync the bill, then retry`,
          warning: true,
          metadata: {
            memoId: local.id,
            targetPurchaseInvoiceId: settlement.targetPurchaseInvoiceId
          }
        });
      }

      const payload = buildQboVendorCreditApplicationPayload({
        memo: local,
        settlement,
        vendorRef,
        bankRef,
        billRemoteId,
        vendorCreditRemoteId: remoteId,
        baseCurrencyCode
      });

      const billPaymentId = await this.qboProvider.applyVendorCredit(
        payload,
        buildQboRequestId(this.companyId, "vendorCreditApply", settlement.id)
      );
      await recordQboMemoApplication({
        database: this.database,
        companyId: this.companyId,
        integration: this.provider.id,
        memoId: local.id,
        settlementId: settlement.id,
        remoteId: billPaymentId || `${remoteId}:${settlement.id}`
      });
      applied.push(settlement.id);
    }

    this.appliedSettlementIds.set(localId, applied);
  }

  private async resolveBankAccountRef(local: QboMemoSource): Promise<Qbo.Ref> {
    const defaults = await this.getAccountDefaults();
    if (!defaults?.bankCashAccount) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `Cannot apply vendor credit for memo ${local.memoId}: QuickBooks Online requires a bank account on a BillPayment even when no cash moves, and no bank/cash account default is configured. Set it under Accounting → Account Defaults, then retry.`,
        warning: true,
        metadata: { memoId: local.id }
      });
    }

    const bankRef = (await this.getAccountRefsById()).get(
      defaults.bankCashAccount
    );
    if (!bankRef) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        message: `Cannot apply vendor credit for memo ${local.memoId}: the company's bank/cash account is not mapped to a QuickBooks Online account, and a BillPayment requires one even at zero cash. Map it on the integration settings page, then retry.`,
        warning: true,
        metadata: {
          memoId: local.id,
          unmappedAccountIds: [defaults.bankCashAccount]
        }
      });
    }

    return bankRef;
  }

  protected async upsertRemoteBatch(
    data: Array<{
      localId: string;
      payload: QboCreatePayload<Qbo.VendorCredit>;
    }>
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    for (const { localId, payload } of data) {
      result.set(localId, await this.upsertRemote(payload, localId));
    }
    return result;
  }
}
