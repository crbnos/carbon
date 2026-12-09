// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import {
  JournalEntrySyncError,
  toPostingDateString
} from "../../../core/posting";
import {
  resolveProviderTaxRate,
  sendsProviderNoTax
} from "../../../core/provider-tax";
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
import { SyncFactory } from "../../../core/sync";
import type { Accounting, ShouldSyncContext } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import {
  SageTransactionSyncer,
  type SageTaxContext,
  toSageAmount
} from "./shared";

const SYNCABLE_STATUSES: ReadonlySet<Accounting.SalesInvoice["status"]> =
  new Set(["Pending", "Submitted", "Partially Paid", "Paid", "Overdue"]);

type SageInvoiceWire = {
  remote?: Sage.SalesInvoice;
  payload?: Sage.SalesInvoicePayload;
};

/**
 * Build Sage `/sales_invoices` line payloads from normalized Carbon sales
 * components, replaying the original posted revenue accounts and mapped tax rates.
 */
export function buildSageSalesInvoiceLines(args: {
  document: SalesDocumentComponents;
  salesLedgerAccountId: string | null;
  serviceLedgerAccountId: string | null;
  shippingLedgerAccountId: string | null;
  tax: SageTaxContext;
}): Sage.InvoiceLinePayload[] {
  const { document, tax } = args;
  return document.components.map((component) => {
    const isShipping =
      component.kind === "LineShipping" || component.kind === "HeaderShipping";
    const isService = !isShipping && isServiceRevenueComponent(component);
    const ledgerAccountId = isShipping
      ? args.shippingLedgerAccountId
      : isService
        ? args.serviceLedgerAccountId
        : args.salesLedgerAccountId;

    if (!ledgerAccountId) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Cannot sync invoice ${document.invoiceId}: missing Sage mapping for ${
          isShipping
            ? "shipping revenue"
            : isService
              ? "service revenue"
              : "sales revenue"
        } account`,
        metadata: { invoiceId: document.invoiceId }
      });
    }

    const noTax = sendsProviderNoTax(component, "sales", tax.facts);
    const resolvedTax = noTax
      ? null
      : resolveProviderTaxRate({
          documentId: document.invoiceId,
          direction: "sales",
          taxCodeId: component.taxCodeId,
          taxPercent: component.taxPercent,
          netAmount: component.netAmount,
          taxAmount: component.taxAmount,
          decimalPlaces: document.decimalPlaces,
          mappings: tax.mappings,
          options: tax.options,
          noTaxCodeFallback: tax.facts.noTaxCodeFallback.has("sales"),
          taxCodeNames: tax.facts.taxCodeNames
        });

    const zeroTaxRateId =
      noTax && tax.options.length > 0
        ? tax.options.find((o) => o.direction === "sales" && o.rate === 0)?.id
        : undefined;

    const description =
      component.quantity === 1 && component.unitAmount === component.netAmount
        ? component.description
        : `${component.description} (${component.quantity} × ${component.unitAmount} ${document.currencyCode})`;

    const taxRateId = resolvedTax?.externalId ?? zeroTaxRateId;
    return {
      description: description.slice(0, 255),
      ledger_account_id: ledgerAccountId,
      quantity: 1,
      unit_price: toSageAmount(component.netAmount, document.decimalPlaces),
      ...(taxRateId ? { tax_rate_id: taxRateId } : {}),
      ...(resolvedTax
        ? {
            tax_amount: toSageAmount(
              component.taxAmount,
              document.decimalPlaces
            )
          }
        : {})
    };
  });
}

/** Pure mapper from a Carbon SalesInvoice + resolved refs -> Sage payload. */
export function mapSalesInvoiceToSagePayload(args: {
  invoice: Accounting.SalesInvoice;
  contactId: string;
  salesLedgerAccountId: string | null;
  serviceLedgerAccountId: string | null;
  shippingLedgerAccountId: string | null;
  tax: SageTaxContext;
}): Sage.SalesInvoicePayload {
  const { invoice } = args;
  const document = buildSalesDocumentComponents(invoice);
  assertNoAssetDisposalComponents(document);

  const invoiceLines = buildSageSalesInvoiceLines({
    document,
    salesLedgerAccountId: args.salesLedgerAccountId,
    serviceLedgerAccountId: args.serviceLedgerAccountId,
    shippingLedgerAccountId: args.shippingLedgerAccountId,
    tax: args.tax
  });

  const date = toPostingDateString(
    invoice.dateIssued ?? invoice.postingDate ?? datetime.timestamp()
  );
  const dueDate = invoice.dateDue
    ? toPostingDateString(invoice.dateDue)
    : undefined;
  const isForeign = invoice.currencyCode !== invoice.baseCurrencyCode;

  return {
    contact_id: args.contactId,
    date,
    ...(dueDate ? { due_date: dueDate } : {}),
    invoice_number: invoice.invoiceId,
    reference: invoice.invoiceId,
    ...(invoice.customerReference
      ? { contact_reference: invoice.customerReference }
      : {}),
    ...(isForeign
      ? {
          currency_id: invoice.currencyCode,
          exchange_rate: invoice.exchangeRate
        }
      : {}),
    invoice_lines: invoiceLines
  };
}

export class SageSalesInvoiceSyncer extends SageTransactionSyncer<
  Accounting.SalesInvoice,
  SageInvoiceWire
> {
  protected readonly entityLabel = "Sales invoice";

  protected override isVoided(local: Accounting.SalesInvoice): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    await this.sageProvider.voidSalesInvoice(remoteId);
  }

  protected async fetchLocal(
    id: string
  ): Promise<Accounting.SalesInvoice | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.SalesInvoice>> {
    return loadSalesInvoices(this.database, { companyId: this.companyId, ids });
  }

  protected async fetchRemote(id: string): Promise<SageInvoiceWire | null> {
    const remote = await this.sageProvider.getSalesInvoice(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<Accounting.SalesInvoice, SageInvoiceWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return "Sales invoices are push-only for Sage Accounting";
    }
    const local = context.localEntity;
    if (!local) return "Invoice could not be loaded";
    if (!SYNCABLE_STATUSES.has(local.status)) {
      return `Invoice status ${local.status} is not eligible for sync`;
    }
    return true;
  }

  private async ensureCustomerRemoteId(customerId: string): Promise<string> {
    const existing = await this.mappingService.getExternalId(
      "customer",
      customerId,
      this.provider.id
    );
    if (existing) return existing;

    const customerSyncer = SyncFactory.getSyncer({
      ...this.context,
      entityType: "customer",
      config: this.provider.getSyncConfig("customer")
    });
    const pushed = await customerSyncer.pushToAccounting(customerId);
    if (pushed.status === "success" && pushed.remoteId) {
      return pushed.remoteId;
    }
    throw new Error(
      `Failed to sync customer ${customerId} to Sage before pushing invoice: ${String(
        pushed.error ?? "unknown error"
      )}`
    );
  }

  private resolveMappedAccount(
    accountIds: ReadonlyMap<string, string>,
    accountId: string,
    label: string,
    invoiceId: string
  ): string {
    const mapped = accountIds.get(accountId);
    if (!mapped) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Cannot sync invoice: original ${label} account has no Sage mapping`,
        metadata: { invoiceId, unmappedAccountIds: [accountId] }
      });
    }
    return mapped;
  }

  protected async mapToRemote(
    local: Accounting.SalesInvoice
  ): Promise<SageInvoiceWire> {
    const document = buildSalesDocumentComponents(local);
    assertNoAssetDisposalComponents(document);

    const [contactId, accountIds, tax] = await Promise.all([
      this.ensureCustomerRemoteId(local.customerId),
      this.getAccountIdsById(),
      this.getTaxContext()
    ]);

    const hasShipping = document.components.some(
      (c) => c.kind === "LineShipping" || c.kind === "HeaderShipping"
    );
    const salesLedgerAccountId = hasSalesRevenueComponent(document.components)
      ? this.resolveMappedAccount(
          accountIds,
          requirePostedSalesAccountId(local),
          "Sales Revenue",
          local.id
        )
      : null;
    const serviceLedgerAccountId = hasServiceRevenueComponent(
      document.components
    )
      ? this.resolveMappedAccount(
          accountIds,
          requirePostedServiceRevenueAccountId(local),
          "Service Revenue",
          local.id
        )
      : null;
    const shippingLedgerAccountId = hasShipping
      ? this.resolveMappedAccount(
          accountIds,
          requirePostedShippingAccountId(local),
          "Shipping Revenue",
          local.id
        )
      : null;

    return {
      payload: mapSalesInvoiceToSagePayload({
        invoice: local,
        contactId,
        salesLedgerAccountId,
        serviceLedgerAccountId,
        shippingLedgerAccountId,
        tax
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<Accounting.SalesInvoice>> {
    throw new Error("Sales invoices are push-only for Sage Accounting");
  }

  protected getRemoteUpdatedAt(wire: SageInvoiceWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<Accounting.SalesInvoice>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Sales invoices are push-only for Sage Accounting");
  }

  protected async upsertRemote(
    wire: SageInvoiceWire,
    localId: string
  ): Promise<string> {
    const created = await this.sageProvider.createSalesInvoice(
      wire.payload!,
      this.createKey(localId)
    );
    return created.id;
  }
}
