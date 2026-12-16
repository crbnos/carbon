// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { salesInvoiceStatus } from "@carbon/database/lifecycle";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import { createMappingService } from "../../../core/external-mapping";
import {
  JournalEntrySyncError,
  toPostingDateString
} from "../../../core/posting";
import {
  assertNoAssetDisposalComponents,
  buildSalesDocumentComponents,
  hasSalesRevenueComponent,
  hasServiceRevenueComponent,
  isServiceRevenueComponent,
  type SalesDocumentComponents
} from "../../../core/sales-document-components";
import {
  loadSalesInvoices,
  requirePostedSalesAccountId,
  requirePostedServiceRevenueAccountId,
  requirePostedShippingAccountId
} from "../../../core/sales-invoice-source";
import { getTaxCodeMappings } from "../../../core/tax-mapping";
import {
  type Accounting,
  BaseEntitySyncer,
  type BatchSyncResult,
  type ShouldSyncContext,
  type SyncResult
} from "../../../core/types";
import { parseQboDate, type Qbo } from "../models";
import { type QboProvider, qboCreateRetry } from "../provider";
import {
  isQboUsCompany,
  loadQboInvoiceTaxCatalog,
  type QboInvoiceTaxCatalog,
  type QboTaxCodeMappings,
  QboTaxContext,
  resolveQboInvoiceTax
} from "./invoice-tax";
import type { QboItemSyncer } from "./item";
import {
  assertQboKeepsCurrency,
  buildQboDocNumberFields,
  loadQboAccountRefsById,
  pickDocumentCounterpart,
  type QboDocNumberSource,
  type QboWriteOmit,
  updateWithSyncTokenRetry
} from "./shared";
import { mergeQboBatchResults, pushQboVoids } from "./void";

/**
 * QboSalesInvoiceSyncer — Carbon sales invoices ↔ QBO Invoice objects
 * (two-way, owner accounting per DEFAULT_SYNC_CONFIG; entityType
 * "invoice" like the Xero counterpart).
 *
 * Push: only posted invoices (same status gate as Xero's
 * SalesInvoiceSyncer). Customer and line items are JIT-synced via
 * ensureDependencySynced before the document; lines become
 * SalesItemLineDetail with ItemRef (the item's QBO id) + Qty/UnitPrice.
 * DocNumber carries the Carbon readable id when it fits QBO's 21-char cap;
 * otherwise PrivateNote carries it ("Carbon <id>"), QBO auto-numbers, and
 * the mapping metadata records which happened (`docNumberSource`).
 *
 * Pull mirrors the Xero counterpart's field set: dates and amounts come
 * back onto the Carbon document, with status derived from Balance/TotalAmt
 * (QBO invoices carry no status enum). Update-only — invoices are never
 * created from QBO.
 */

// Only posted invoices are pushed (behavior copied from the Xero syncer)
const SYNCABLE_STATUSES: Accounting.SalesInvoice["status"][] = [
  "Pending",
  "Submitted",
  "Partially Paid",
  "Paid",
  "Overdue"
];

/**
 * Derive the Carbon invoice status from QBO's Balance/TotalAmt (QBO has no
 * invoice status enum). Pure — exported for tests.
 */
export function deriveCarbonInvoiceStatus(
  totalAmt: number | undefined,
  balance: number | undefined
): Accounting.SalesInvoice["status"] | undefined {
  if (balance === undefined) return undefined;
  if (balance <= 0) return "Paid";
  if (totalAmt !== undefined && balance < totalAmt) return "Partially Paid";
  return "Submitted";
}

/**
 * Build QBO SalesItemLineDetail lines from Carbon invoice lines. Pure —
 * exported for tests. Lines reference the synthetic per-revenue-account items
 * (resolved by ensureDependencySynced before mapping); lines without an
 * item ship without an ItemRef.
 */
export function buildQboInvoiceLines(args: {
  document: SalesDocumentComponents;
  salesItemRemoteId: string | null;
  /** The item for the Service Revenue account; a service job's components. */
  serviceItemRemoteId: string | null;
  shippingItemRemoteId: string | null;
  lineTaxCodeRefs: ReadonlyMap<string, Qbo.Ref>;
}): Array<Omit<Qbo.InvoiceLine, "Id">> {
  return args.document.components.map((component) => {
    const shipping =
      component.kind === "LineShipping" || component.kind === "HeaderShipping";
    // Every line references a synthetic item standing for the posted revenue
    // ACCOUNT, not the Carbon item — a QBO item's account IS the line's
    // account (no per-line override). Carbon posts all merchandise revenue to
    // one account and all service job revenue to one, so per-item items
    // bought no GL fidelity.
    const itemId = shipping
      ? args.shippingItemRemoteId
      : isServiceRevenueComponent(component)
        ? args.serviceItemRemoteId
        : args.salesItemRemoteId;
    if (!itemId)
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Invoice component ${component.id} has no QuickBooks item mapping`,
        metadata: {
          invoiceId: args.document.invoiceId,
          componentId: component.id
        }
      });
    const taxCode = args.lineTaxCodeRefs.get(component.id);
    if (!taxCode)
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_TAX_CODES",
        warning: true,
        message: `Invoice component ${component.id} has no resolved QuickBooks tax code`,
        metadata: {
          invoiceId: args.document.invoiceId,
          componentId: component.id
        }
      });
    return {
      Description: component.description,
      Amount: component.netAmount,
      DetailType: "SalesItemLineDetail",
      SalesItemLineDetail: {
        ItemRef: itemId ? { value: itemId } : undefined,
        Qty: component.quantity,
        UnitPrice: component.unitAmount,
        TaxCodeRef: taxCode
      }
    };
  });
}

function hasShippingComponent(document: SalesDocumentComponents): boolean {
  return document.components.some(
    (line) => line.kind === "LineShipping" || line.kind === "HeaderShipping"
  );
}

export type QboInvoicePushPlan = {
  remoteExchangeRate: number;
  isUS: boolean;
  tax: ReturnType<typeof resolveQboInvoiceTax>;
  shippingAccountId: string | null;
  salesRevenueAccountId: string | null;
  serviceRevenueAccountId: string | null;
};

/**
 * The tax, account, component and currency preflight of one invoice push. It
 * throws every refusal before the caller writes a dependency: a QBO Customer
 * created for an invoice that is then refused is a counterparty in the
 * customer's books that nothing in Carbon asked for. Pure — exported for tests.
 */
export function planQboInvoicePush(args: {
  local: Accounting.SalesInvoice;
  document: SalesDocumentComponents;
  catalog: QboInvoiceTaxCatalog;
  mappings: QboTaxCodeMappings | undefined;
  /** Carbon account id → QBO account; read when the invoice has shipping. */
  accountRefs: ReadonlyMap<string, Qbo.Ref> | undefined;
}): QboInvoicePushPlan {
  const { local, document, catalog, mappings } = args;
  const remoteExchangeRate = 1 / local.exchangeRate;
  if (!Number.isFinite(remoteExchangeRate))
    throw new Error("QuickBooks exchange rate must be finite");
  const tax = resolveQboInvoiceTax({ document, catalog, mappings });
  const shippingAccountId = hasShippingComponent(document)
    ? requirePostedShippingAccountId(local)
    : null;
  if (shippingAccountId && !args.accountRefs?.has(shippingAccountId))
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      message:
        "Cannot sync invoice: original Shipping Revenue account has no QuickBooks mapping",
      metadata: {
        invoiceId: local.id,
        unmappedAccountIds: [shippingAccountId]
      }
    });
  // A fixed-asset disposal has no sales-revenue posting to replay, so it is
  // refused rather than bound to the sales item and reported as revenue.
  assertNoAssetDisposalComponents(document);
  return {
    remoteExchangeRate,
    isUS: isQboUsCompany(catalog),
    tax,
    shippingAccountId,
    salesRevenueAccountId: hasSalesRevenueComponent(document.components)
      ? requirePostedSalesAccountId(local)
      : null,
    serviceRevenueAccountId: hasServiceRevenueComponent(document.components)
      ? requirePostedServiceRevenueAccountId(local)
      : null
  };
}

/** The QBO invoice for a planned push. Pure — exported for tests. */
export function buildQboInvoice(args: {
  local: Accounting.SalesInvoice;
  document: SalesDocumentComponents;
  plan: QboInvoicePushPlan;
  customerRemoteId: string;
  salesItemRemoteId: string | null;
  serviceItemRemoteId: string | null;
  shippingItemRemoteId: string | null;
}): Omit<Qbo.Invoice, QboWriteOmit> {
  const { local, document, plan } = args;
  const dueDate =
    local.dateDue ??
    parseDate(toPostingDateString(local.dateIssued ?? datetime.timestamp()))
      .add({ days: 30 })
      .toString();

  const docNumber = buildQboDocNumberFields(local.invoiceId);

  return {
    DocNumber: docNumber.DocNumber,
    PrivateNote: docNumber.PrivateNote,
    TxnDate: local.dateIssued ?? undefined,
    DueDate: dueDate,
    CustomerRef: { value: args.customerRemoteId },
    CurrencyRef: { value: document.currencyCode },
    ExchangeRate: plan.remoteExchangeRate,
    ...(plan.isUS ? {} : { GlobalTaxCalculation: "TaxExcluded" as const }),
    TxnTaxDetail: plan.tax.txnTaxDetail,
    Line: buildQboInvoiceLines({
      document,
      salesItemRemoteId: args.salesItemRemoteId,
      serviceItemRemoteId: args.serviceItemRemoteId,
      shippingItemRemoteId: args.shippingItemRemoteId,
      lineTaxCodeRefs: plan.tax.lineTaxCodeRefs
    })
  };
}

export class QboSalesInvoiceSyncer extends BaseEntitySyncer<
  Accounting.SalesInvoice,
  Qbo.Invoice,
  QboWriteOmit
> {
  private readonly taxContext = new QboTaxContext({
    catalog: () => loadQboInvoiceTaxCatalog(this.qboProvider),
    mappings: () =>
      getTaxCodeMappings(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      })
  });
  private shippingAccountRefsPromise?: ReturnType<
    typeof loadQboAccountRefsById
  >;
  private shippingItemSyncerPromise?: Promise<QboItemSyncer>;

  private getAccountRefs() {
    this.shippingAccountRefsPromise ??= loadQboAccountRefsById(this.database, {
      companyId: this.companyId,
      integration: this.provider.id
    }).catch((error) => {
      this.shippingAccountRefsPromise = undefined;
      throw error;
    });
    return this.shippingAccountRefsPromise;
  }

  private getShippingItemSyncer(): Promise<QboItemSyncer> {
    if (!this.shippingItemSyncerPromise)
      this.shippingItemSyncerPromise = (async () => {
        const [{ SyncFactory }, { QboItemSyncer }] = await Promise.all([
          import("../../../core/sync"),
          import("./item")
        ]);
        const syncer = SyncFactory.getSyncer({
          ...this.context,
          entityType: "item",
          config: this.provider.getSyncConfig("item") ?? {
            enabled: true,
            direction: "push-to-accounting",
            owner: "carbon"
          }
        });
        if (!(syncer instanceof QboItemSyncer))
          throw new Error(
            "QuickBooks shipping requires the existing item syncer"
          );
        return syncer;
      })();
    return this.shippingItemSyncerPromise;
  }

  // Bookkeeping for linkEntities: concurrency metadata per remote id and
  // the DocNumber carrier per local id (recorded during mapToRemote)
  private remoteMetaById = new Map<
    string,
    { syncToken?: string; lastUpdatedTime?: string }
  >();
  private docNumberSourceByLocalId = new Map<string, QboDocNumberSource>();

  private get qboProvider(): QboProvider {
    return this.provider as QboProvider;
  }

  // A synced invoice voided in Carbon is removed in QuickBooks, not pushed again.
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
      entityType: "invoice",
      entityIds,
      removeRemote: (remoteId) =>
        this.qboProvider.removeTransaction("invoice", remoteId)
    });
  }

  private rememberRemoteEntity(
    remote: Pick<Qbo.Invoice, "Id" | "SyncToken" | "MetaData"> | null
  ): void {
    if (!remote?.Id) return;
    this.remoteMetaById.set(remote.Id, {
      syncToken: remote.SyncToken,
      lastUpdatedTime: remote.MetaData?.LastUpdatedTime
    });
  }

  // =================================================================
  // 1. ID MAPPING — mapping metadata records the DocNumber carrier
  // =================================================================

  protected override async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date,
    lastSyncedAt?: string
  ): Promise<void> {
    const seen = this.remoteMetaById.get(remoteId);
    const docNumberSource = this.docNumberSourceByLocalId.get(localId);

    const metadata: Record<string, unknown> = {};
    if (seen?.syncToken !== undefined) metadata.syncToken = seen.syncToken;
    if (docNumberSource) metadata.docNumberSource = docNumberSource;

    const txMappingService = createMappingService(tx, this.companyId);
    await txMappingService.link(
      "invoice",
      localId,
      this.provider.id,
      remoteId,
      {
        remoteUpdatedAt:
          remoteUpdatedAt ?? parseQboDate(seen?.lastUpdatedTime) ?? undefined,
        lastSyncedAt,
        ...(Object.keys(metadata).length > 0 ? { metadata } : {})
      }
    );
  }

  // =================================================================
  // 2. TIMESTAMP EXTRACTION
  // =================================================================

  protected getRemoteUpdatedAt(remote: Qbo.Invoice): Date | null {
    return parseQboDate(remote.MetaData?.LastUpdatedTime);
  }

  // =================================================================
  // 3. LOCAL FETCH (Single + Batch)
  // =================================================================

  async fetchLocal(id: string): Promise<Accounting.SalesInvoice | null> {
    const invoices = await this.fetchInvoicesByIds([id]);
    return invoices.get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.SalesInvoice>> {
    return this.fetchInvoicesByIds(ids);
  }

  private fetchInvoicesByIds(
    ids: string[]
  ): Promise<Map<string, Accounting.SalesInvoice>> {
    return loadSalesInvoices(this.database, { companyId: this.companyId, ids });
  }

  // =================================================================
  // 4. REMOTE FETCH (Single + Batch)
  // =================================================================

  async fetchRemote(id: string): Promise<Qbo.Invoice | null> {
    const invoice = await this.qboProvider.getInvoice(id);
    this.rememberRemoteEntity(invoice);
    return invoice;
  }

  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, Qbo.Invoice>> {
    const result = new Map<string, Qbo.Invoice>();
    for (const id of ids) {
      const invoice = await this.fetchRemote(id);
      if (invoice) result.set(invoice.Id, invoice);
    }
    return result;
  }

  // =================================================================
  // 5. TRANSFORMATION (Carbon -> QBO)
  // =================================================================

  /** Each pushed invoice's Carbon total, for matching one QuickBooks has. */
  private readonly localTotals = new Map<string, number>();

  protected async mapToRemote(
    local: Accounting.SalesInvoice
  ): Promise<Omit<Qbo.Invoice, QboWriteOmit>> {
    this.localTotals.set(local.id, Number(local.totalAmount));
    await assertQboKeepsCurrency(this.qboProvider, {
      currencyCode: local.currencyCode,
      subject: `invoice ${local.invoiceId}`
    });
    const document = buildSalesDocumentComponents(local);
    const catalog = await this.taxContext.catalog(local.id);
    // A component with a Carbon tax code goes out with its mapped QuickBooks
    // code; the mappings are read only when the invoice has one.
    const mappings = document.components.some(
      (component) => component.taxCodeId
    )
      ? await this.taxContext.mappings(local.id)
      : undefined;
    const plan = planQboInvoicePush({
      local,
      document,
      catalog,
      mappings,
      accountRefs: hasShippingComponent(document)
        ? await this.getAccountRefs()
        : undefined
    });
    // Tax, account, component and currency preflight finishes before any
    // dependency writes.
    const customerRemoteId = await this.ensureDependencySynced(
      "customer",
      local.customerId
    );
    const salesItemRemoteId = plan.salesRevenueAccountId
      ? await (
          await this.getShippingItemSyncer()
        ).ensureSalesItem({
          revenueAccountId: plan.salesRevenueAccountId
        })
      : null;
    // A second synthetic item when the Service Revenue account differs; the
    // same item when the posting fell back to the Sales account.
    const serviceItemRemoteId = plan.serviceRevenueAccountId
      ? await (
          await this.getShippingItemSyncer()
        ).ensureSalesItem({
          revenueAccountId: plan.serviceRevenueAccountId
        })
      : null;
    const shippingItemRemoteId = plan.shippingAccountId
      ? await (
          await this.getShippingItemSyncer()
        ).ensureShippingItem({
          shippingAccountId: plan.shippingAccountId
        })
      : null;
    this.docNumberSourceByLocalId.set(
      local.id,
      buildQboDocNumberFields(local.invoiceId).source
    );

    return buildQboInvoice({
      local,
      document,
      plan,
      customerRemoteId,
      salesItemRemoteId,
      serviceItemRemoteId,
      shippingItemRemoteId
    });
  }

  // =================================================================
  // 6. TRANSFORMATION (QBO -> Carbon)
  // =================================================================

  protected async mapToLocal(
    remote: Qbo.Invoice
  ): Promise<Partial<Accounting.SalesInvoice>> {
    const lines: Accounting.SalesInvoiceLine[] = (remote.Line ?? [])
      .filter((line) => line.DetailType === "SalesItemLineDetail")
      .map((line, index) => ({
        id: line.Id ?? `line-${index}`,
        invoiceLineType: "Part",
        itemId: null, // Resolved by ItemRef mapping during upsertLocal if needed
        itemCode: null,
        description: line.Description ?? null,
        quantity: line.SalesItemLineDetail?.Qty ?? 0,
        unitPrice: line.SalesItemLineDetail?.UnitPrice ?? 0,
        shippingCost: 0,
        addOnCost: 0,
        nonTaxableAddOnCost: 0,
        taxPercent: 0,
        lineAmount: line.Amount
      }));

    return {
      status: deriveCarbonInvoiceStatus(remote.TotalAmt, remote.Balance),
      dateIssued: remote.TxnDate ?? null,
      dateDue: remote.DueDate ?? null,
      totalAmount: remote.TotalAmt ?? 0,
      balance: remote.Balance ?? 0,
      lines
    };
  }

  // =================================================================
  // 7. UPSERT LOCAL (Update existing only)
  // =================================================================

  protected async upsertLocal(
    tx: KyselyTx,
    data: Partial<Accounting.SalesInvoice>,
    remoteId: string
  ): Promise<string> {
    const existingLocalId = await this.getLocalId(remoteId);

    if (!existingLocalId) {
      throw new Error(
        `Cannot create new invoices from QuickBooks Online. Invoice with remote ID ${remoteId} not found locally.`
      );
    }

    const mirrored = await tx
      .updateTable("salesInvoice")
      .set({
        status: data.status,
        dateIssued: data.dateIssued,
        dateDue: data.dateDue,
        totalAmount: data.totalAmount,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", existingLocalId)
      .where("companyId", "=", this.companyId)
      .where(
        "status",
        "in",
        data.status
          ? salesInvoiceStatus.from(data.status)
          : salesInvoiceStatus.states
      )
      .returning("id")
      .executeTakeFirst();
    // The remote moved it where Carbon's lifecycle refuses (reopened a
    // document Carbon voided or closed): Carbon's state stands.
    if (!mirrored) return existingLocalId;

    // Line items are not updated from QBO to preserve Carbon's line
    // structure (Xero-syncer parity)

    return existingLocalId;
  }

  // =================================================================
  // 8. UPSERT REMOTE (create, or sparse update with SyncToken retry)
  // =================================================================

  protected async upsertRemote(
    data: Omit<Qbo.Invoice, QboWriteOmit>,
    localId: string
  ): Promise<string> {
    const existingRemoteId =
      (await this.getRemoteId(localId)) ??
      (await this.findExistingDocument(data, localId));

    if (!existingRemoteId) {
      const created = await this.qboProvider.createInvoice(
        data,
        this.createKey(localId),
        qboCreateRetry(this.attemptCreateKey(localId), { refresh: true })
      );
      this.rememberRemoteEntity(created);
      return created.Id;
    }

    const updated = await updateWithSyncTokenRetry({
      entityLabel: "invoice",
      remoteId: existingRemoteId,
      fetchCurrent: () => this.qboProvider.getInvoice(existingRemoteId),
      update: (syncToken) =>
        this.qboProvider.updateInvoice({
          ...data,
          Id: existingRemoteId,
          SyncToken: syncToken
        })
    });
    this.rememberRemoteEntity(updated);
    return updated.Id;
  }

  /**
   * A invoice QuickBooks already has under this number for this party, which
   * the push then updates instead of creating a second one.
   * @throws DOCUMENT_NUMBER_CONFLICT when the number is taken otherwise
   */
  private async findExistingDocument(
    data: Omit<Qbo.Invoice, QboWriteOmit>,
    localId: string
  ): Promise<string | null> {
    const total = this.localTotals.get(localId);
    if (total === undefined || !Number.isFinite(total)) return null;
    const partyRemoteId = data.CustomerRef?.value;
    if (!data.DocNumber || !partyRemoteId) return null;
    const pick = pickDocumentCounterpart({
      label: "invoice",
      docNumber: data.DocNumber,
      partyRemoteId,
      total,
      candidates: await this.qboProvider.findTransactionsByDocNumber(
        "Invoice",
        data.DocNumber
      )
    });
    if (!pick) return null;
    if ("conflict" in pick) throw pick.conflict;
    return pick.link;
  }

  protected async upsertRemoteBatch(
    data: Array<{
      localId: string;
      payload: Omit<Qbo.Invoice, QboWriteOmit>;
    }>
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    for (const { localId, payload } of data) {
      result.set(localId, await this.upsertRemote(payload, localId));
    }
    return result;
  }

  // =================================================================
  // 9. SHOULD SYNC (same gate as the Xero counterpart)
  // =================================================================

  protected override shouldSync(
    context: ShouldSyncContext<Accounting.SalesInvoice, Qbo.Invoice>
  ): boolean | string {
    if (context.direction === "push" && context.localEntity) {
      if (!SYNCABLE_STATUSES.includes(context.localEntity.status)) {
        return `Invoice must be posted before syncing (current status: ${context.localEntity.status})`;
      }
      if (context.localEntity.lines.length === 0) {
        return `EMPTY_DOCUMENT: invoice ${context.localEntity.invoiceId} has no lines, so there is nothing to send`;
      }
    }

    return true;
  }
}
