// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { datetime } from "@carbon/utils/datetime";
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
import type { Accounting, ShouldSyncContext } from "../../../core/types";
import type {
  Rillet,
  RilletInvoiceCreate,
  RilletTransactionWriteOmit
} from "../models";
import {
  buildRilletIdempotencyKey,
  isRilletUnknownExternalReferenceTypeError
} from "../provider";
import {
  describeSalesRepFieldBlock,
  loadSalesRepFieldResolution,
  rilletConnectionScope,
  type SalesRepFieldResolution
} from "../sales-rep-field";
import type { RilletItemSyncer } from "./item";
import {
  carbonCompanyExternalReference,
  carbonExternalReference,
  customerCustomExternalReference,
  loadRilletAccountCodesById,
  RILLET_CARBON_COMPANY_REFERENCE_TYPE,
  RILLET_CARBON_REFERENCE_TYPE,
  RilletTransactionSyncer,
  toRilletExchangeRate,
  toRilletMoney
} from "./shared";

/**
 * RilletSalesInvoiceSyncer — Carbon sales invoices → Rillet revenue recognition
 * invoices (push-only; entityType "invoice").
 *
 * REVENUE_RECOGNITION_ONLY keeps Carbon as the invoice issuer while Rillet
 * carries receivables and recognizes net revenue on the posting date. Unlike
 * AR_ONLY, the v4 scope honors the fixed document-to-subsidiary exchange rate.
 *
 * Customer and line items are JIT-synced via ensureDependencySynced
 * before the document. Rillet revenue recognition items REQUIRE a product_id, so a
 * line without a Carbon item cannot be represented — it fails with a
 * structured Warning listing the lines (UNMAPPED_ACCOUNTS envelope: the
 * closest user-fixable code available; the core error-code list has no
 * missing-item code yet).
 *
 * Posted amounts stay immutable. A local void deletes the native invoice;
 * its retained mapping prevents duplicate creation or deletion on retries.
 */

// Only posted invoices are pushed (same status gate as the Xero/QBO
// sales-invoice syncers)
const SYNCABLE_STATUSES: Accounting.SalesInvoice["status"][] = [
  "Pending",
  "Submitted",
  "Partially Paid",
  "Paid",
  "Overdue"
];

/**
 * Map a Carbon sales invoice to the Rillet revenue recognition create payload. Pure —
 * exported for tests.
 *
 * Every line references a synthetic product — `salesProductRemoteId` for
 * merchandise, `serviceProductRemoteId` for a service job's lines,
 * `shippingProductRemoteId` for shipping — each standing for the posted
 * revenue ACCOUNT rather than a Carbon item. Rillet requires
 * `product_id` on every line, but Carbon posts all merchandise revenue to a
 * single account, so per-item products bought no GL fidelity and mirrored the
 * whole parts catalog into Rillet.
 *
 * Throws the structured UNMAPPED_ACCOUNTS Warning when the product for a line's
 * kind was not resolved.
 */
function preflightRilletComponents(document: SalesDocumentComponents): void {
  // Only QUANTITY is checked. A missing `itemId` used to fail here because each
  // merchandise line resolved its own Rillet product; lines now reference the
  // synthetic per-revenue-account product, so an item-less line (a manual
  // charge, a service line) is ordinary and must not be refused.
  const unsupported = document.components.filter(
    (line) => line.quantity < 0.00001
  );
  if (unsupported.length > 0)
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      message:
        "Cannot sync invoice: Rillet revenue recognition lines require a positive quantity; some components have unsupported quantities",
      metadata: {
        invoiceId: document.invoiceId,
        componentIds: unsupported.map((line) => line.id)
      }
    });
}

export function mapSalesInvoiceToRilletInvoice(args: {
  invoice: Accounting.SalesInvoice;
  document: SalesDocumentComponents;
  shippingProductRemoteId: string | null;
  shippingAccountCode: string | null;
  customerRemoteId: string;
  salesProductRemoteId: string | null;
  /** The product for the Service Revenue account; a service job's components. */
  serviceProductRemoteId: string | null;
  subsidiaryId: string | null;
  companyId: string;
  /** Link back to the Carbon invoice — REQUIRED by Rillet on
   * CUSTOMER_CUSTOM references. */
  documentUrl: string;
  /** The rep Field ref per invoice line id, from a `ready`
   *  `resolveSalesRepField`. Absent: the company has not opted in and no
   *  item carries fields. */
  salesRepRefsByLineId?: ReadonlyMap<string, Rillet.ItemFieldRef | null>;
}): RilletInvoiceCreate {
  const { invoice } = args;
  const document = args.document;
  const currency = document.currencyCode;
  preflightRilletComponents(document);
  const invoiceDate = toPostingDateString(
    invoice.postingDate ?? invoice.dateIssued ?? datetime.timestamp()
  );
  const items: Rillet.InvoiceItem[] = document.components.map((component) => {
    const shipping =
      component.kind === "LineShipping" || component.kind === "HeaderShipping";
    const productId = shipping
      ? args.shippingProductRemoteId
      : isServiceRevenueComponent(component)
        ? args.serviceProductRemoteId
        : args.salesProductRemoteId;
    if (!productId || (shipping && !args.shippingAccountCode))
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Invoice component ${component.id} has no resolved Rillet product/account mapping`,
        metadata: { invoiceId: document.invoiceId, componentId: component.id }
      });
    // The rep rides on the line's merchandise item only; add-ons and
    // shipping stay untagged so the rep's total is what was sold.
    const salesRepRef =
      component.kind === "Merchandise" && component.sourceLineId
        ? (args.salesRepRefsByLineId?.get(component.sourceLineId) ?? null)
        : null;
    return {
      product_id: productId,
      description: component.description,
      quantity: component.quantity,
      total_amount: toRilletMoney(
        component.netAmount,
        currency,
        document.decimalPlaces
      ),
      revenue: {
        period: { start: invoiceDate, end: invoiceDate },
        pattern: "DAILY",
        ...(shipping ? { account_code: args.shippingAccountCode! } : {})
      },
      ...(salesRepRef ? { fields: [salesRepRef] } : {}),
      external_references: [
        customerCustomExternalReference(component.id, args.documentUrl)
      ]
    };
  });

  return {
    scope: "REVENUE_RECOGNITION_ONLY",
    exchange_rate: toRilletExchangeRate({
      baseCurrencyCode: invoice.baseCurrencyCode,
      documentCurrencyCode: currency,
      foreignPerBaseRate: invoice.exchangeRate,
      date: invoiceDate
    }),
    customer_id: args.customerRemoteId,
    invoice_number: invoice.invoiceId,
    invoice_date: invoiceDate,
    // Rillet defaults due_date to invoice_date when omitted
    ...(invoice.dateDue
      ? { due_date: toPostingDateString(invoice.dateDue) }
      : {}),
    ...(document.totalTax !== 0
      ? {
          tax_amount: toRilletMoney(
            document.totalTax,
            currency,
            document.decimalPlaces
          )
        }
      : {}),
    ...(args.subsidiaryId ? { subsidiary_id: args.subsidiaryId } : {}),
    items,
    // CUSTOMER_CUSTOM satisfies Rillet rev-rec validation (accepted integration
    // type); the carbon / carbon-company refs stay for origin auditing.
    external_references: [
      carbonExternalReference(invoice.id),
      carbonCompanyExternalReference(args.companyId),
      customerCustomExternalReference(invoice.id, args.documentUrl)
    ]
  };
}

function hasShippingComponent(document: SalesDocumentComponents): boolean {
  return document.components.some(
    (line) => line.kind === "LineShipping" || line.kind === "HeaderShipping"
  );
}

/**
 * The account and component preflight of one invoice push. It throws every
 * refusal before the caller writes a dependency: pushing the customer first
 * left a counterparty in the customer's Rillet books for an invoice Rillet
 * would never receive. Pure — exported for tests.
 */
export function planRilletInvoicePush(args: {
  local: Accounting.SalesInvoice;
  document: SalesDocumentComponents;
  /** Carbon account id → Rillet code; read when the invoice has shipping. */
  accountCodes: ReadonlyMap<string, string> | undefined;
}): {
  shippingAccount: { id: string; code: string } | null;
  salesRevenueAccountId: string | null;
  serviceRevenueAccountId: string | null;
} {
  const { local, document } = args;
  preflightRilletComponents(document);
  let shippingAccount: { id: string; code: string } | null = null;
  if (hasShippingComponent(document)) {
    const id = requirePostedShippingAccountId(local);
    const code = args.accountCodes?.get(id);
    if (!code)
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message:
          "Cannot sync invoice: original Shipping Revenue account has no Rillet mapping",
        metadata: { invoiceId: local.id, unmappedAccountIds: [id] }
      });
    shippingAccount = { id, code };
  }
  // A fixed-asset disposal has no sales-revenue posting to replay, so it is
  // refused rather than bound to the sales product and reported as revenue.
  assertNoAssetDisposalComponents(document);
  return {
    shippingAccount,
    salesRevenueAccountId: hasSalesRevenueComponent(document.components)
      ? requirePostedSalesAccountId(local)
      : null,
    serviceRevenueAccountId: hasServiceRevenueComponent(document.components)
      ? requirePostedServiceRevenueAccountId(local)
      : null
  };
}

export class RilletSalesInvoiceSyncer extends RilletTransactionSyncer<
  Accounting.SalesInvoice,
  Rillet.Invoice,
  RilletTransactionWriteOmit
> {
  protected get pushOnlyEntityLabel(): string {
    return "Sales invoices";
  }

  private shippingAccountCodesPromise?: ReturnType<
    typeof loadRilletAccountCodesById
  >;
  private shippingItemSyncerPromise?: Promise<RilletItemSyncer>;

  private getShippingAccountCodes() {
    this.shippingAccountCodesPromise ??= loadRilletAccountCodesById(
      this.database,
      {
        companyId: this.companyId,
        integration: this.provider.id
      }
    ).catch((error) => {
      this.shippingAccountCodesPromise = undefined;
      throw error;
    });
    return this.shippingAccountCodesPromise;
  }

  /**
   * The rep Field resolution of one invoice: `not-configured` unless the
   * company chose a Field. Read-only here and in Rillet, so a preview or a
   * retry can call it too. Only the lines that become merchandise items are
   * resolved: a line that sends no item cannot hold the invoice. The Field
   * list is read fresh for each invoice, so a value finance deactivates
   * during a drain holds the invoices not yet sent.
   */
  async resolveSalesRepField(
    local: Accounting.SalesInvoice,
    document: SalesDocumentComponents = buildSalesDocumentComponents(local)
  ): Promise<SalesRepFieldResolution> {
    const itemLineIds = new Set(
      document.components.flatMap((component) =>
        component.kind === "Merchandise" && component.sourceLineId
          ? [component.sourceLineId]
          : []
      )
    );
    return loadSalesRepFieldResolution({
      database: this.database,
      companyId: this.companyId,
      integrationId: this.provider.id,
      connection: rilletConnectionScope(this.rilletProvider.config.credentials),
      listFields: () => this.rilletProvider.listFields(),
      lines: local.lines
        .filter((line) => itemLineIds.has(line.id))
        .map((line) => ({
          lineId: line.id,
          salesPersonId: line.salesPersonId ?? null,
          salesPersonName: line.salesPersonName ?? null,
          salesPersonCapturedAt: line.salesPersonCapturedAt ?? null
        }))
    });
  }

  private getShippingItemSyncer(): Promise<RilletItemSyncer> {
    if (!this.shippingItemSyncerPromise)
      this.shippingItemSyncerPromise = (async () => {
        const [{ SyncFactory }, { RilletItemSyncer }] = await Promise.all([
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
        if (!(syncer instanceof RilletItemSyncer))
          throw new Error("Rillet shipping requires the existing item syncer");
        return syncer;
      })();
    return this.shippingItemSyncerPromise;
  }

  // =================================================================
  // 1. LOCAL FETCH (Single + Batch)
  // =================================================================

  protected override isVoided(local: Accounting.SalesInvoice): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    await this.rilletProvider.deleteInvoice(remoteId);
  }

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
  // 2. REMOTE FETCH (Single + Batch)
  // =================================================================

  async fetchRemote(id: string): Promise<Rillet.Invoice | null> {
    return this.rilletProvider.getInvoice(id);
  }

  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, Rillet.Invoice>> {
    const result = new Map<string, Rillet.Invoice>();
    for (const id of ids) {
      const invoice = await this.rilletProvider.getInvoice(id);
      if (invoice) result.set(invoice.id, invoice);
    }
    return result;
  }

  // =================================================================
  // 3. SHOULD SYNC (posted-invoice gate)
  // =================================================================

  protected override shouldSync(
    context: ShouldSyncContext<Accounting.SalesInvoice, Rillet.Invoice>
  ): boolean | string {
    if (context.direction === "pull") {
      return "Sales invoices are push-only; pulling invoices from Rillet is not supported";
    }

    if (context.localEntity) {
      if (!SYNCABLE_STATUSES.includes(context.localEntity.status)) {
        return `Invoice must be posted before syncing (current status: ${context.localEntity.status})`;
      }
    }

    return true;
  }

  // =================================================================
  // 4. TRANSFORMATION (Carbon -> Rillet)
  // =================================================================

  protected async mapToRemote(
    local: Accounting.SalesInvoice
  ): Promise<RilletInvoiceCreate> {
    const document = buildSalesDocumentComponents(local);
    const plan = planRilletInvoicePush({
      local,
      document,
      accountCodes: hasShippingComponent(document)
        ? await this.getShippingAccountCodes()
        : undefined
    });
    // Before any dependency write: a held invoice must leave nothing behind
    // in Rillet, and the retry after finance's fix sends it once.
    const salesRep = await this.resolveSalesRepField(local, document);
    if (salesRep.status === "blocked")
      throw new JournalEntrySyncError({
        errorCode: "SALES_REP_FIELD_UNRESOLVED",
        warning: true,
        message: `Cannot sync invoice: ${describeSalesRepFieldBlock(salesRep)}`,
        metadata: {
          invoiceId: local.id,
          fieldId: salesRep.selection?.fieldId ?? null,
          issues: salesRep.issues,
          lines: salesRep.lines.filter((line) => line.state === "unresolved")
        }
      });

    const customerRemoteId = await this.ensureDependencySynced(
      "customer",
      local.customerId
    );
    // Merchandise lines reference ONE synthetic product standing for the
    // invoice's posted revenue account — not the Carbon item. Rillet requires
    // `product_id` on every line, but Carbon has no per-item revenue account
    // (`post-sales-invoice` credits `accountDefault.salesAccount` for all
    // merchandise), so the item bought no GL fidelity while dragging the entire
    // parts catalog into Rillet Products. The account is replayed from the
    // POSTED journal, so a historical invoice keeps its own account.
    const salesProductRemoteId = plan.salesRevenueAccountId
      ? await (
          await this.getShippingItemSyncer()
        ).ensureSalesProduct({
          revenueAccountId: plan.salesRevenueAccountId,
          baseCurrencyCode: local.baseCurrencyCode,
          baseCurrencyDecimals: local.baseCurrencyDecimalPlaces
        })
      : null;
    // A second synthetic product when the Service Revenue account differs;
    // the same product when the posting fell back to the Sales account.
    const serviceProductRemoteId = plan.serviceRevenueAccountId
      ? await (
          await this.getShippingItemSyncer()
        ).ensureSalesProduct({
          revenueAccountId: plan.serviceRevenueAccountId,
          baseCurrencyCode: local.baseCurrencyCode,
          baseCurrencyDecimals: local.baseCurrencyDecimalPlaces
        })
      : null;
    const shippingProductRemoteId = plan.shippingAccount
      ? await (
          await this.getShippingItemSyncer()
        ).ensureShippingProduct({
          shippingAccountId: plan.shippingAccount.id,
          baseCurrencyCode: local.baseCurrencyCode,
          baseCurrencyDecimals: local.baseCurrencyDecimalPlaces
        })
      : null;

    // Dynamic import: keeps @carbon/env (module-load env validation) out of
    // the module graph for consumers and tests that never push an invoice
    // (same pattern as the payment syncer's auth import).
    const { getAppUrl } = await import("@carbon/env");

    return mapSalesInvoiceToRilletInvoice({
      invoice: local,
      document,
      shippingProductRemoteId,
      salesProductRemoteId,
      serviceProductRemoteId,
      shippingAccountCode: plan.shippingAccount?.code ?? null,
      customerRemoteId,
      subsidiaryId: this.rilletProvider.subsidiaryId,
      companyId: this.companyId,
      documentUrl: `${getAppUrl()}/x/sales-invoice/${local.id}`,
      salesRepRefsByLineId:
        salesRep.status === "ready" ? salesRep.refsByLineId : undefined
    });
  }

  // =================================================================
  // 5. UPSERT REMOTE (create-only; RilletTransactionSyncer hard-skips
  //    already-mapped ids — updates are a follow-up)
  // =================================================================

  protected async upsertRemote(
    data: RilletInvoiceCreate,
    localId: string
  ): Promise<string> {
    try {
      const created = await this.rilletProvider.createInvoice(
        data,
        buildRilletIdempotencyKey({
          companyId: this.companyId,
          operation: "invoice",
          localId
        })
      );
      return created.id;
    } catch (error) {
      // REVENUE_RECOGNITION_ONLY invoices REQUIRE external_references, so the optional-
      // reference strip fallback the master-data syncers use cannot apply —
      // registering the slugs in the Rillet dashboard is the only fix.
      if (isRilletUnknownExternalReferenceTypeError(error)) {
        throw new JournalEntrySyncError({
          errorCode: "EXTERNAL_REFERENCE_TYPE_MISSING",
          message: `Cannot sync invoice: Rillet requires external references on REVENUE_RECOGNITION_ONLY invoices, and this organization has no "${RILLET_CARBON_REFERENCE_TYPE}" / "${RILLET_CARBON_COMPANY_REFERENCE_TYPE}" reference types registered. Add them under Rillet Settings → External References, then retry.`,
          warning: true,
          metadata: { invoiceId: localId }
        });
      }
      throw error;
    }
  }
}
