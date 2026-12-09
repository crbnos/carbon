// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import {
  type BillTaxLine,
  planBillTaxLines
} from "../../../core/bill-tax-plan";
import {
  type BillCostingResult,
  costingLineItemLabel,
  loadBillCostingLines
} from "../../../core/document-costing";
import {
  JournalEntrySyncError,
  noPostedJournalMessage,
  toPostingDateString
} from "../../../core/posting";
import { resolveProviderTaxRate } from "../../../core/provider-tax";
import { SyncFactory } from "../../../core/sync";
import type { Accounting, ShouldSyncContext } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import {
  SageTransactionSyncer,
  type SageTaxContext,
  toSageAmount
} from "./shared";

const SYNCABLE_STATUSES: ReadonlySet<Accounting.Bill["status"]> = new Set([
  "Pending",
  "Open",
  "Return",
  "Debit Note Issued",
  "Partially Paid",
  "Paid",
  "Overdue"
]);

type SageBillWire = {
  remote?: Sage.PurchaseInvoice;
  payload?: Sage.PurchaseInvoicePayload;
};

/**
 * Build Sage `/purchase_invoices` line payloads from account-costed, tax-planned
 * bill lines, resolving each Carbon account to its Sage `ledger_account_id`.
 */
export function buildSagePurchaseInvoiceLines(args: {
  bill: Accounting.Bill;
  lines: readonly BillTaxLine[];
  accountIdsById: ReadonlyMap<string, string>;
  decimalPlaces: number;
  tax: SageTaxContext;
}): Sage.InvoiceLinePayload[] {
  const { bill, lines, accountIdsById, decimalPlaces, tax } = args;

  if (lines.length === 0) {
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      message: noPostedJournalMessage({
        subject: `bill ${bill.invoiceId}`,
        journal: "Purchase Invoice",
        document: "invoice"
      }),
      metadata: { billId: bill.id }
    });
  }

  const unmapped = new Set<string>();
  const lineIdsWithoutAccount: string[] = [];
  for (const { leg } of lines) {
    if (!leg.accountId) {
      lineIdsWithoutAccount.push(leg.id);
      continue;
    }
    if (!accountIdsById.get(leg.accountId)) {
      unmapped.add(leg.accountId);
    }
  }

  if (unmapped.size > 0 || lineIdsWithoutAccount.length > 0) {
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      message: `Cannot sync bill ${bill.invoiceId}: ${unmapped.size} account(s) have no Sage mapping. Map the account(s) on the integration settings page, then retry.`,
      metadata: {
        billId: bill.id,
        unmappedAccountIds: [...unmapped],
        ...(lineIdsWithoutAccount.length > 0 ? { lineIdsWithoutAccount } : {})
      }
    });
  }

  const zeroPurchaseTaxRateId = tax.options.find(
    (o) => o.direction === "purchase" && o.rate === 0
  )?.id;

  return lines.map((line) => {
    const ledgerAccountId = accountIdsById.get(line.leg.accountId!)!;
    const resolvedTax = line.tax
      ? resolveProviderTaxRate({
          documentId: bill.invoiceId,
          direction: "purchase",
          taxCodeId: line.tax.taxCodeId,
          taxPercent: line.tax.taxPercent,
          netAmount: line.amount,
          taxAmount: line.tax.taxAmount,
          decimalPlaces,
          mappings: tax.mappings,
          options: tax.options,
          noTaxCodeFallback: tax.facts.noTaxCodeFallback.has("purchase"),
          taxCodeNames: tax.facts.taxCodeNames
        })
      : null;

    const description =
      costingLineItemLabel(line.leg) ??
      line.leg.description ??
      `Bill ${bill.invoiceId}`;
    const taxRateId = resolvedTax?.externalId ?? zeroPurchaseTaxRateId;

    return {
      description: description.slice(0, 255),
      ledger_account_id: ledgerAccountId,
      quantity: 1,
      unit_price: toSageAmount(line.amount, decimalPlaces),
      ...(taxRateId ? { tax_rate_id: taxRateId } : {}),
      ...(resolvedTax
        ? { tax_amount: toSageAmount(line.tax!.taxAmount, decimalPlaces) }
        : {})
    };
  });
}

/** Pure mapper from Carbon Bill + costing + tax plan -> Sage payload. */
export function mapBillToSagePayload(args: {
  bill: Accounting.Bill;
  contactId: string;
  costing: Pick<
    BillCostingResult,
    | "lines"
    | "taxLedger"
    | "currencyCode"
    | "exchangeRate"
    | "documentTotal"
    | "decimalPlaces"
    | "baseCurrencyCode"
    | "postingDate"
  >;
  accountIdsById: ReadonlyMap<string, string>;
  tax: SageTaxContext;
}): Sage.PurchaseInvoicePayload {
  const { bill, costing } = args;
  const plan = planBillTaxLines(costing, {
    id: bill.id,
    label: bill.invoiceId
  });
  const invoiceLines = buildSagePurchaseInvoiceLines({
    bill,
    lines: plan.lines,
    accountIdsById: args.accountIdsById,
    decimalPlaces: costing.decimalPlaces,
    tax: args.tax
  });

  const date = toPostingDateString(bill.dateIssued ?? costing.postingDate);
  const dueDate = bill.dateDue
    ? toPostingDateString(bill.dateDue)
    : parseDate(date).add({ days: 30 }).toString();
  const isForeign = costing.currencyCode !== costing.baseCurrencyCode;

  return {
    contact_id: args.contactId,
    date,
    due_date: dueDate,
    reference: bill.invoiceId,
    ...(bill.supplierReference
      ? { vendor_reference: bill.supplierReference }
      : {}),
    ...(isForeign
      ? {
          currency_id: costing.currencyCode,
          exchange_rate: costing.exchangeRate
        }
      : {}),
    invoice_lines: invoiceLines
  };
}

export class SageBillSyncer extends SageTransactionSyncer<
  Accounting.Bill,
  SageBillWire
> {
  protected readonly entityLabel = "Bill";

  protected override isVoided(local: Accounting.Bill): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    await this.sageProvider.voidPurchaseInvoice(remoteId);
  }

  protected async fetchLocal(id: string): Promise<Accounting.Bill | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.Bill>> {
    if (ids.length === 0) return new Map();

    const billRows = await this.database
      .selectFrom("purchaseInvoice")
      .leftJoin("purchaseInvoices", "purchaseInvoices.id", "purchaseInvoice.id")
      .select([
        "purchaseInvoice.id",
        "purchaseInvoice.companyId",
        "purchaseInvoice.invoiceId",
        "purchaseInvoice.supplierId",
        "purchaseInvoice.status",
        "purchaseInvoice.dateIssued",
        "purchaseInvoice.dateDue",
        "purchaseInvoice.datePaid",
        "purchaseInvoice.currencyCode",
        "purchaseInvoice.exchangeRate",
        "purchaseInvoice.subtotal",
        "purchaseInvoice.totalTax",
        "purchaseInvoice.totalDiscount",
        "purchaseInvoice.totalAmount",
        "purchaseInvoices.balance",
        "purchaseInvoice.supplierReference",
        "purchaseInvoice.updatedAt"
      ])
      .where("purchaseInvoice.id", "in", ids)
      .where("purchaseInvoice.companyId", "=", this.companyId)
      .execute();

    if (billRows.length === 0) return new Map();

    const lineRows = await this.database
      .selectFrom("purchaseInvoiceLine")
      .leftJoin("item", "item.id", "purchaseInvoiceLine.itemId")
      .leftJoin("account", "account.id", "purchaseInvoiceLine.accountId")
      .select([
        "purchaseInvoiceLine.id",
        "purchaseInvoiceLine.invoiceId",
        "purchaseInvoiceLine.description",
        "purchaseInvoiceLine.quantity",
        "purchaseInvoiceLine.unitPrice",
        "purchaseInvoiceLine.itemId",
        "purchaseInvoiceLine.accountId",
        "purchaseInvoiceLine.taxPercent",
        "purchaseInvoiceLine.taxAmount",
        "purchaseInvoiceLine.totalAmount",
        "purchaseInvoiceLine.purchaseOrderLineId",
        "item.readableId as itemCode",
        "account.number as accountNumber"
      ])
      .where(
        "purchaseInvoiceLine.invoiceId",
        "in",
        billRows.map((b) => b.id)
      )
      .where("purchaseInvoiceLine.companyId", "=", this.companyId)
      .execute();

    const linesByInvoice = new Map<string, typeof lineRows>();
    for (const line of lineRows) {
      const list = linesByInvoice.get(line.invoiceId) ?? [];
      list.push(line);
      linesByInvoice.set(line.invoiceId, list);
    }

    const now = datetime.timestamp();
    const result = new Map<string, Accounting.Bill>();
    for (const row of billRows) {
      result.set(row.id, {
        id: row.id,
        companyId: row.companyId,
        invoiceId: row.invoiceId,
        supplierId: row.supplierId ?? null,
        supplierExternalId: null,
        status: row.status,
        dateIssued: row.dateIssued ? toPostingDateString(row.dateIssued) : null,
        dateDue: row.dateDue ? toPostingDateString(row.dateDue) : null,
        datePaid: row.datePaid ? toPostingDateString(row.datePaid) : null,
        currencyCode: row.currencyCode ?? "USD",
        exchangeRate: Number(row.exchangeRate ?? 1),
        subtotal: Number(row.subtotal ?? 0),
        totalTax: Number(row.totalTax ?? 0),
        totalDiscount: Number(row.totalDiscount ?? 0),
        totalAmount: Number(row.totalAmount ?? 0),
        balance: Number(row.balance ?? 0),
        supplierReference: row.supplierReference ?? null,
        updatedAt: row.updatedAt ?? now,
        lines: (linesByInvoice.get(row.id) ?? []).map((line) => ({
          id: line.id,
          description: line.description ?? null,
          quantity: Number(line.quantity ?? 0),
          unitPrice: Number(line.unitPrice ?? 0),
          itemId: line.itemId ?? null,
          itemCode: line.itemCode ?? null,
          accountId: line.accountId ?? null,
          accountNumber: line.accountNumber ?? null,
          taxPercent: line.taxPercent != null ? Number(line.taxPercent) : null,
          taxAmount: line.taxAmount != null ? Number(line.taxAmount) : null,
          totalAmount: Number(line.totalAmount ?? 0),
          purchaseOrderLineId: line.purchaseOrderLineId ?? null
        }))
      });
    }
    return result;
  }

  protected async fetchRemote(id: string): Promise<SageBillWire | null> {
    const remote = await this.sageProvider.getPurchaseInvoice(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<Accounting.Bill, SageBillWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return "Bills are push-only for Sage Accounting";
    }
    const local = context.localEntity;
    if (!local) return "Bill could not be loaded";
    if (!local.supplierId) return "Bill has no supplier";
    if (!SYNCABLE_STATUSES.has(local.status)) {
      return `Bill status ${local.status} is not eligible for sync`;
    }
    return true;
  }

  private async ensureVendorRemoteId(supplierId: string): Promise<string> {
    const existing = await this.mappingService.getExternalId(
      "vendor",
      supplierId,
      this.provider.id
    );
    if (existing) return existing;

    const vendorSyncer = SyncFactory.getSyncer({
      ...this.context,
      entityType: "vendor",
      config: this.provider.getSyncConfig("vendor")
    });
    const pushed = await vendorSyncer.pushToAccounting(supplierId);
    if (pushed.status === "success" && pushed.remoteId) {
      return pushed.remoteId;
    }
    throw new Error(
      `Failed to sync supplier ${supplierId} to Sage before pushing bill: ${String(
        pushed.error ?? "unknown error"
      )}`
    );
  }

  protected async mapToRemote(local: Accounting.Bill): Promise<SageBillWire> {
    const [contactId, costing, accountIdsById, tax] = await Promise.all([
      this.ensureVendorRemoteId(local.supplierId!),
      loadBillCostingLines(this.database, {
        companyId: this.companyId,
        billId: local.id
      }),
      this.getAccountIdsById(),
      this.getTaxContext()
    ]);

    return {
      payload: mapBillToSagePayload({
        bill: local,
        contactId,
        costing,
        accountIdsById,
        tax
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<Accounting.Bill>> {
    throw new Error("Bills are push-only for Sage Accounting");
  }

  protected getRemoteUpdatedAt(wire: SageBillWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<Accounting.Bill>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Bills are push-only for Sage Accounting");
  }

  protected async upsertRemote(
    wire: SageBillWire,
    localId: string
  ): Promise<string> {
    const created = await this.sageProvider.createPurchaseInvoice(
      wire.payload!,
      this.createKey(localId)
    );
    return created.id;
  }
}
