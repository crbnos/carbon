// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  assertExchangeRate,
  toBaseAmount
} from "@carbon/database/accounting-currency";
import type { KyselyTx } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { sql } from "kysely";
import {
  getAccountMappings,
  loadAccountCodesById
} from "../../../core/account-mapping";
import {
  billHasReverseCharge,
  planBillTaxLines
} from "../../../core/bill-tax-plan";
import {
  type BillCostingResult,
  loadBillCostingLines
} from "../../../core/document-costing";
import { createMappingService } from "../../../core/external-mapping";
import { JournalEntrySyncError } from "../../../core/posting";
import {
  type Accounting,
  BaseEntitySyncer,
  type BatchSyncResult,
  type ShouldSyncContext,
  type SyncResult
} from "../../../core/types";
import { throwXeroApiError } from "../../../core/utils";
import { parseDotnetDate, toXeroDateString, type Xero } from "../models";
import type { XeroProvider } from "../provider";
import { hasXeroMappedTax, XeroTaxContextLoader } from "../tax";
import { buildXeroBillLineItems, takesBillFallback } from "./bill-lines";
import { mergeBatchResults, pushXeroVoids } from "./void";

// Note: This syncer uses the default ID mapping from BaseEntitySyncer
// which uses the externalIntegrationMapping table with entityType "bill"

// Type for rows returned from purchaseInvoice queries
type BillRow = {
  id: string;
  companyId: string;
  invoiceId: string;
  supplierId: string | null;
  status:
    | "Draft"
    | "Pending"
    | "Open"
    | "Return"
    | "Debit Note Issued"
    | "Paid"
    | "Partially Paid"
    | "Overdue"
    | "Voided";
  dateIssued: string | null;
  dateDue: string | null;
  datePaid: string | null;
  currencyCode: string;
  exchangeRate: number;
  subtotal: number;
  totalTax: number;
  totalDiscount: number;
  totalAmount: number;
  balance: number;
  supplierReference: string | null;
  updatedAt: string | null;
  customFields: Record<string, unknown> | null;
};

// Type for rows returned from purchaseInvoiceLine queries
type BillLineRow = {
  id: string;
  invoiceId: string;
  description: string | null;
  quantity: number;
  unitPrice: number | null;
  itemId: string | null;
  accountNumber: string | null;
  taxPercent: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
  itemCode: string | null;
  purchaseOrderLineId: string | null;
};

// Status mapping between Carbon and Xero
const CARBON_TO_XERO_STATUS: Record<BillRow["status"], Xero.Invoice["Status"]> =
  {
    Draft: "DRAFT",
    Pending: "SUBMITTED",
    Open: "AUTHORISED",
    Return: "DRAFT", // No direct equivalent, map to DRAFT
    "Debit Note Issued": "AUTHORISED",
    Paid: "PAID",
    "Partially Paid": "AUTHORISED", // Xero tracks partial payment via AmountDue
    Overdue: "AUTHORISED", // Xero doesn't have overdue status
    Voided: "VOIDED"
  };

const XERO_TO_CARBON_STATUS: Record<
  Xero.Invoice["Status"],
  Accounting.Bill["status"]
> = {
  DRAFT: "Draft",
  SUBMITTED: "Pending",
  AUTHORISED: "Open",
  PAID: "Paid",
  VOIDED: "Voided",
  DELETED: "Voided"
};

// Only posted bills are pushed (Draft has no journal to replay).
const SYNCABLE_STATUSES: Accounting.Bill["status"][] = [
  "Pending",
  "Open",
  "Return",
  "Debit Note Issued",
  "Partially Paid",
  "Paid",
  "Overdue"
];

// Xero rejects line edits on a bill that already carries payments.
const PAID_STATUSES: Accounting.Bill["status"][] = ["Paid", "Partially Paid"];

/** The Xero bill for resolved lines. Pure — exported for tests. */
export function buildXeroBill(args: {
  local: Accounting.Bill;
  costing: Pick<
    BillCostingResult,
    "currencyCode" | "exchangeRate" | "baseCurrencyCode"
  >;
  existingRemoteId: string | null;
  contactId: string;
  lineItems: ReturnType<typeof buildXeroBillLineItems>;
}): Omit<Xero.Invoice, "UpdatedDateUTC"> {
  const { local, existingRemoteId, contactId, lineItems } = args;
  const { currencyCode, exchangeRate, baseCurrencyCode } = args.costing;
  // Calculate due date: use dateDue if provided, otherwise default to Net 30
  let dueDate = local.dateDue;
  if (!dueDate && local.dateIssued) {
    const issued = new Date(local.dateIssued);
    issued.setDate(issued.getDate() + 30);
    dueDate = issued.toISOString().split("T")[0]; // YYYY-MM-DD format
  } else if (!dueDate) {
    // If no dateIssued either, default to 30 days from now
    const now = new Date();
    now.setDate(now.getDate() + 30);
    dueDate = now.toISOString().split("T")[0];
  }

  return {
    InvoiceID: existingRemoteId!,
    Type: "ACCPAY",
    InvoiceNumber: local.invoiceId,
    Reference: local.supplierReference ?? undefined,
    Contact: { ContactID: contactId },
    Date: local.dateIssued ?? undefined,
    DueDate: dueDate,
    Status: CARBON_TO_XERO_STATUS[local.status],
    CurrencyCode: currencyCode,
    // Pin every foreign snapshot, including negotiated 1:1 rates.
    CurrencyRate: currencyCode !== baseCurrencyCode ? exchangeRate : undefined,
    // Xero computes the totals from the lines (no SubTotal/TotalTax/Total
    // conflict). Lines with a mapped rate state amounts net of the tax they
    // carry; a tax-neutral replay sends no line tax and no LineAmountTypes.
    ...(hasXeroMappedTax(lineItems)
      ? { LineAmountTypes: "Exclusive" as const }
      : {}),
    LineItems: lineItems
  };
}

export class BillSyncer extends BaseEntitySyncer<
  Accounting.Bill,
  Xero.Invoice,
  "UpdatedDateUTC"
> {
  private accountCodesByIdPromise?: Promise<Map<string, string>>;
  private readonly taxContext = new XeroTaxContextLoader(
    this.database,
    { companyId: this.companyId, integration: this.provider.id },
    this.provider as XeroProvider
  );
  private get xeroProvider(): XeroProvider {
    return this.provider as XeroProvider;
  }

  // A synced bill voided in Carbon is voided in Xero, not pushed again.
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
    return mergeBatchResults(voids.results, rest);
  }

  private pushVoids(entityIds: string[]) {
    return pushXeroVoids({
      database: this.database,
      companyId: this.companyId,
      provider: this.xeroProvider,
      entityType: "bill",
      entityIds
    });
  }

  // =================================================================
  // 1. ID MAPPING - Uses default implementation from BaseEntitySyncer
  // The entityType "bill" maps to the purchaseInvoice table
  // =================================================================

  protected override async linkEntities(
    tx: KyselyTx,
    localId: string,
    remoteId: string,
    remoteUpdatedAt?: Date
  ): Promise<void> {
    // Use the mapping service to link bill -> purchaseInvoice
    const txMappingService = createMappingService(tx, this.companyId);
    await txMappingService.link("bill", localId, this.provider.id, remoteId, {
      remoteUpdatedAt
    });
  }

  // =================================================================
  // 2. TIMESTAMP EXTRACTION
  // =================================================================

  protected getRemoteUpdatedAt(remote: Xero.Invoice): Date | null {
    if (!remote.UpdatedDateUTC) return null;
    return parseDotnetDate(remote.UpdatedDateUTC);
  }

  // =================================================================
  // 3. LOCAL FETCH (Single + Batch)
  // =================================================================

  async fetchLocal(id: string): Promise<Accounting.Bill | null> {
    const bills = await this.fetchBillsByIds([id]);
    return bills.get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.Bill>> {
    if (ids.length === 0) return new Map();
    return this.fetchBillsByIds(ids);
  }

  private async fetchBillsByIds(
    ids: string[]
  ): Promise<Map<string, Accounting.Bill>> {
    if (ids.length === 0) return new Map();

    // Fetch bills
    const billRows = await this.database
      .selectFrom("purchaseInvoice")
      // `balance` is derived (totalAmount - posted payment applications) and
      // lives only on the `purchaseInvoices` view now, not the base table.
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
        "purchaseInvoice.updatedAt",
        "purchaseInvoice.customFields"
      ])
      .where("purchaseInvoice.id", "in", ids)
      .where("purchaseInvoice.companyId", "=", this.companyId)
      .execute();

    if (billRows.length === 0) return new Map();

    // Fetch lines for all bills
    const billIds = billRows.map((b) => b.id);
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
        "purchaseInvoiceLine.taxPercent",
        "purchaseInvoiceLine.taxAmount",
        "purchaseInvoiceLine.totalAmount",
        "purchaseInvoiceLine.purchaseOrderLineId",
        "item.readableId as itemCode",
        "account.number as accountNumber"
      ])
      .where("purchaseInvoiceLine.invoiceId", "in", billIds)
      .execute();

    // Fetch supplier external IDs for mapping via the mapping service
    const supplierIds = billRows
      .map((b) => b.supplierId)
      .filter((id): id is string => id !== null);

    const supplierExternalIds = new Map<string, string | null>();
    if (supplierIds.length > 0) {
      const mappingService = createMappingService(
        this.database,
        this.companyId
      );
      for (const supplierId of supplierIds) {
        const externalId = await mappingService.getExternalId(
          "vendor",
          supplierId,
          this.provider.id
        );
        supplierExternalIds.set(supplierId, externalId);
      }
    }

    // Group lines by invoice
    const linesByInvoice = new Map<string, BillLineRow[]>();
    for (const line of lineRows) {
      const existing = linesByInvoice.get(line.invoiceId) ?? [];
      existing.push(line as BillLineRow);
      linesByInvoice.set(line.invoiceId, existing);
    }

    // Transform to Accounting.Bill
    const result = new Map<string, Accounting.Bill>();
    for (const row of billRows) {
      const lines = linesByInvoice.get(row.id) ?? [];
      result.set(row.id, {
        id: row.id,
        companyId: row.companyId,
        invoiceId: row.invoiceId,
        supplierId: row.supplierId,
        supplierExternalId: row.supplierId
          ? (supplierExternalIds.get(row.supplierId) ?? null)
          : null,
        status: row.status,
        dateIssued: row.dateIssued,
        dateDue: row.dateDue,
        datePaid: row.datePaid,
        currencyCode: row.currencyCode,
        exchangeRate: Number(row.exchangeRate) || 1,
        subtotal: Number(row.subtotal) || 0,
        totalTax: Number(row.totalTax) || 0,
        totalDiscount: Number(row.totalDiscount) || 0,
        totalAmount: Number(row.totalAmount) || 0,
        balance: Number(row.balance) || 0,
        supplierReference: row.supplierReference,
        lines: lines.map((line) => ({
          id: line.id,
          description: line.description,
          quantity: Number(line.quantity) || 0,
          unitPrice: Number(line.unitPrice) || 0,
          itemId: line.itemId,
          itemCode: line.itemCode,
          accountNumber: line.accountNumber,
          taxPercent: line.taxPercent != null ? Number(line.taxPercent) : null,
          taxAmount: line.taxAmount != null ? Number(line.taxAmount) : null,
          totalAmount: Number(line.totalAmount) || 0,
          purchaseOrderLineId: line.purchaseOrderLineId
        })),
        updatedAt: row.updatedAt ?? new Date().toISOString(),
        raw: row
      });
    }

    return result;
  }

  // =================================================================
  // 4. REMOTE FETCH (Single + Batch)
  // =================================================================

  async fetchRemote(id: string): Promise<Xero.Invoice | null> {
    const result = await this.xeroProvider.request<{
      Invoices: Xero.Invoice[];
    }>("GET", `/Invoices/${id}`);

    if (result.error) return null;

    const data = result.data as { Invoices: Xero.Invoice[] } | undefined;
    const invoice = data?.Invoices?.[0];

    // Only return if it's a Bill (ACCPAY)
    if (!invoice || invoice.Type !== "ACCPAY") {
      return null;
    }

    return invoice;
  }

  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, Xero.Invoice>> {
    const result = new Map<string, Xero.Invoice>();
    if (ids.length === 0) return result;

    const response = await this.xeroProvider.request<{
      Invoices: Xero.Invoice[];
    }>("GET", `/Invoices?IDs=${ids.join(",")}`);

    if (response.error) {
      throwXeroApiError("fetch bills batch", response);
    }

    const data = response.data as { Invoices: Xero.Invoice[] } | undefined;
    for (const invoice of data?.Invoices ?? []) {
      // Only include Bills (ACCPAY)
      if (invoice.Type === "ACCPAY") {
        result.set(invoice.InvoiceID, invoice);
      }
    }

    return result;
  }

  // =================================================================
  // SHOULD SYNC (posted-bill gate on push)
  // =================================================================

  protected override shouldSync(
    context: ShouldSyncContext<Accounting.Bill, Xero.Invoice>
  ): boolean | string {
    if (context.direction === "push" && context.localEntity) {
      if (!SYNCABLE_STATUSES.includes(context.localEntity.status)) {
        return `Bill must be posted before syncing (current status: ${context.localEntity.status})`;
      }
    }

    return true;
  }

  private getAccountCodesById(): Promise<Map<string, string>> {
    if (!this.accountCodesByIdPromise) {
      this.accountCodesByIdPromise = loadAccountCodesById(this.database, {
        companyId: this.companyId,
        integration: this.provider.id
      });
    }
    return this.accountCodesByIdPromise;
  }

  // =================================================================
  // 5. TRANSFORMATION (Carbon -> Xero) — account-costed journal replay
  // =================================================================

  protected async mapToRemote(
    local: Accounting.Bill
  ): Promise<Omit<Xero.Invoice, "UpdatedDateUTC">> {
    const existingRemoteId = await this.getRemoteId(local.id);

    // Paid-doc guard: Xero rejects line-item edits to a bill that already
    // carries payments — surface a Warning instead of pushing a line rewrite
    // (forward-only; the operator voids/unapplies the payment to re-push).
    if (existingRemoteId && PAID_STATUSES.includes(local.status)) {
      throw new JournalEntrySyncError({
        errorCode: "DOC_HAS_PAYMENTS",
        message: `Cannot re-push bill ${local.invoiceId} to Xero: it is ${local.status} and Xero rejects edits to a bill with payments. Void/unapply the payment in Xero, then retry (or leave it — the original push already reflects Carbon's journal).`,
        warning: true,
        metadata: { billId: local.id, status: local.status }
      });
    }

    // Account-costed replay of the bill's posted Purchase Invoice journal.
    const accountCodesById = await this.getAccountCodesById();
    const costing = await loadBillCostingLines(this.database, {
      companyId: this.companyId,
      billId: local.id
    });
    // A bill with no recoverable tax and no zero-rated code replays every leg
    // at NONE and never reads the tax rates.
    const plan = planBillTaxLines(costing, {
      id: local.id,
      label: `bill ${local.invoiceId}`
    });

    // Untaxed code-less legs and the untaxed freight of a fully recoverable
    // code take the mapped fallback rate, except on a Reverse Charge bill,
    // which goes out tax-neutral (Phase 1).
    const noTaxCodeFallback =
      !billHasReverseCharge(costing.lines) &&
      (await this.taxContext.facts()).noTaxCodeFallback.has("purchase");
    const needsRates =
      plan.sendsTax ||
      (noTaxCodeFallback && plan.lines.some(takesBillFallback));

    // Every tax resolves here, before the supplier dependency is written.
    const lineItems = buildXeroBillLineItems({
      bill: local,
      lines: plan.lines,
      accountCodesById,
      tax: needsRates
        ? {
            context: await this.taxContext.load(),
            decimalPlaces: costing.decimalPlaces
          }
        : undefined,
      noTaxCodeFallback,
      // v1: no item gets ItemCode on a bill line — proving a Xero item is
      // non-tracked needs a live per-item fetch (env-gated); attaching
      // ItemCode for a tracked item would double-post inventory. The
      // account-costed lines carry the item in Description instead.
      nonTrackedItemIds: undefined
    });

    // Get supplier's Xero ContactID - ensure supplier is synced first
    let contactId = local.supplierExternalId;
    if (!contactId && local.supplierId) {
      contactId = await this.ensureDependencySynced("vendor", local.supplierId);
    }

    if (!contactId) {
      throw new Error(
        `Cannot sync bill ${local.id}: No supplier linked or supplier not synced to Xero`
      );
    }

    return buildXeroBill({
      local,
      costing,
      existingRemoteId,
      contactId,
      lineItems
    });
  }

  // =================================================================
  // 6. TRANSFORMATION (Xero -> Carbon)
  // =================================================================

  protected async mapToLocal(
    remote: Xero.Invoice
  ): Promise<Partial<Accounting.Bill>> {
    const company = await this.database
      .selectFrom("company")
      .select("baseCurrencyCode")
      .where("id", "=", this.companyId)
      .executeTakeFirst();
    const currencyCode = remote.CurrencyCode ?? company?.baseCurrencyCode;
    if (!currencyCode || !company?.baseCurrencyCode)
      throw new Error("Xero bill currency metadata is required");
    const exchangeRate =
      remote.CurrencyRate ??
      (currencyCode === company.baseCurrencyCode ? 1 : null);
    if (exchangeRate === null)
      throw new Error("Xero foreign bill exchange rate is required");
    assertExchangeRate(exchangeRate);
    if (currencyCode === company.baseCurrencyCode && exchangeRate !== 1)
      throw new Error("Base-currency bill requires identity exchange rate");

    // Determine Carbon status based on Xero status and amounts
    let status = XERO_TO_CARBON_STATUS[remote.Status];

    // Check for partial payment
    if (
      remote.Status === "AUTHORISED" &&
      remote.AmountPaid &&
      remote.AmountPaid > 0 &&
      remote.AmountDue &&
      remote.AmountDue > 0
    ) {
      status = "Partially Paid";
    }

    // Check for overdue (would need to compare DueDate with current date)
    if (
      remote.Status === "AUTHORISED" &&
      remote.DueDate &&
      (toXeroDateString(remote.DueDate) ?? "") <
        datetime.today("UTC").toString()
    ) {
      status = "Overdue";
    }

    // Map line items
    const lines: Accounting.BillLine[] = (remote.LineItems ?? []).map(
      (line, index) => {
        // Extract [ref:<id>] from description if present
        const refMatch = line.Description?.match(/\s*\[ref:([^\]]+)\]$/);
        const purchaseOrderLineId = refMatch?.[1] ?? null;
        const description =
          line.Description?.replace(/\s*\[ref:[^\]]+\]$/, "") ?? null;

        return {
          id: line.LineItemID ?? `temp-${index}`,
          description,
          quantity: line.Quantity ?? 1,
          unitPrice: line.UnitAmount ?? 0,
          itemId: null, // Will be resolved during upsertLocal if ItemCode matches
          itemCode: line.ItemCode ?? null,
          accountNumber: line.AccountCode ?? null,
          taxPercent: null,
          taxAmount: line.TaxAmount ?? null,
          totalAmount: line.LineAmount ?? 0,
          purchaseOrderLineId
        };
      }
    );

    return {
      invoiceId: remote.InvoiceNumber ?? remote.InvoiceID,
      supplierExternalId: remote.Contact.ContactID,
      status,
      dateIssued: toXeroDateString(remote.Date),
      dateDue: toXeroDateString(remote.DueDate),
      datePaid: remote.Status === "PAID" ? new Date().toISOString() : null,
      currencyCode,
      exchangeRate,
      subtotal: toBaseAmount(remote.SubTotal ?? 0, exchangeRate),
      totalTax: toBaseAmount(remote.TotalTax ?? 0, exchangeRate),
      totalDiscount: 0,
      totalAmount: toBaseAmount(remote.Total ?? 0, exchangeRate),
      balance: toBaseAmount(remote.AmountDue ?? 0, exchangeRate),
      supplierReference: remote.Reference ?? null,
      lines,
      updatedAt: remote.UpdatedDateUTC
        ? parseDotnetDate(remote.UpdatedDateUTC).toISOString()
        : new Date().toISOString()
    };
  }

  // =================================================================
  // 7. UPSERT LOCAL
  // =================================================================

  protected async upsertLocal(
    tx: KyselyTx,
    data: Partial<Accounting.Bill>,
    remoteId: string
  ): Promise<string> {
    if (!data.currencyCode || data.exchangeRate == null)
      throw new Error(
        "Bill currency and exchange rate are required before storing supplier amounts"
      );
    assertExchangeRate(data.exchangeRate);
    const existingLocalId = await this.getLocalId(remoteId);

    // Resolve supplier from Xero ContactID using mapping service
    let supplierId: string | null = null;
    if (data.supplierExternalId) {
      const txMappingService = createMappingService(tx, this.companyId);
      supplierId = await txMappingService.getEntityId(
        this.provider.id,
        data.supplierExternalId,
        "vendor"
      );
    }

    if (existingLocalId) {
      // Update existing purchase invoice (mapping is handled by linkEntities in base class)
      await tx
        .updateTable("purchaseInvoice")
        .set({
          supplierId,
          status: data.status,
          dateIssued: data.dateIssued,
          dateDue: data.dateDue,
          datePaid: data.datePaid,
          currencyCode: data.currencyCode,
          exchangeRate: data.exchangeRate,
          subtotal: data.subtotal,
          totalTax: data.totalTax,
          totalDiscount: data.totalDiscount,
          totalAmount: data.totalAmount,
          supplierReference: data.supplierReference,
          updatedAt: new Date().toISOString()
        })
        .where("id", "=", existingLocalId)
        .where("companyId", "=", this.companyId)
        .execute();

      // Update lines - delete existing and recreate
      await this.upsertLines(tx, existingLocalId, data.lines ?? []);

      return existingLocalId;
    }

    // Create new purchase invoice from Xero
    // This requires: supplierInteractionId, invoiceId (sequence), createdBy, companyId

    if (!supplierId) {
      throw new Error(
        `Cannot create purchase invoice from Xero: Supplier with Xero ContactID ${data.supplierExternalId} not found in Carbon. Sync the vendor first.`
      );
    }

    // Get a default user for createdBy (company owner or first admin)
    const defaultUser = await this.getDefaultUser(tx);
    if (!defaultUser) {
      throw new Error(
        `Cannot create purchase invoice from Xero: No default user found for company ${this.companyId}`
      );
    }

    // Create supplier interaction for this invoice
    const supplierInteraction = await tx
      .insertInto("supplierInteraction")
      .values({
        companyId: this.companyId,
        supplierId
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    // Get next invoice ID from sequence
    const sequenceResult = await sql<{ get_next_sequence: string }>`
      SELECT get_next_sequence('purchaseInvoice', ${this.companyId}) as get_next_sequence
    `.execute(tx);

    const invoiceId =
      sequenceResult.rows[0]?.get_next_sequence ??
      data.invoiceId ??
      `XERO-${remoteId.slice(0, 8)}`;

    // Insert the new purchase invoice
    const newInvoice = await tx
      .insertInto("purchaseInvoice")
      .values({
        invoiceId,
        companyId: this.companyId,
        createdBy: defaultUser,
        supplierId,
        supplierInteractionId: supplierInteraction.id,
        status: data.status ?? "Draft",
        dateIssued: data.dateIssued ?? null,
        dateDue: data.dateDue ?? null,
        datePaid: data.datePaid ?? null,
        currencyCode: data.currencyCode,
        exchangeRate: data.exchangeRate,
        subtotal: data.subtotal ?? 0,
        totalTax: data.totalTax ?? 0,
        totalDiscount: data.totalDiscount ?? 0,
        totalAmount: data.totalAmount ?? 0,
        supplierReference: data.supplierReference ?? null
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    // Insert lines for the new invoice
    await this.upsertLines(tx, newInvoice.id, data.lines ?? []);

    return newInvoice.id;
  }

  /**
   * Get a default user for system-generated records.
   * Tries company owner first, then falls back to first active employee.
   */
  private async getDefaultUser(tx: KyselyTx): Promise<string | null> {
    // Try company group owner first
    const group = await tx
      .selectFrom("company")
      .innerJoin("companyGroup", "companyGroup.id", "company.companyGroupId")
      .select("companyGroup.ownerId")
      .where("company.id", "=", this.companyId)
      .executeTakeFirst();

    if (group?.ownerId) {
      return group.ownerId;
    }

    // Fall back to first active employee for this company (by user creation date)
    const employee = await tx
      .selectFrom("employeeJob")
      .innerJoin("user", "user.id", "employeeJob.id")
      .select("employeeJob.id")
      .where("employeeJob.companyId", "=", this.companyId)
      .where("user.active", "=", true)
      .orderBy("user.createdAt", "asc")
      .limit(1)
      .executeTakeFirst();

    return employee?.id ?? null;
  }

  private async upsertLines(
    tx: KyselyTx,
    invoiceId: string,
    lines: Accounting.BillLine[]
  ): Promise<void> {
    // Delete existing lines
    await tx
      .deleteFrom("purchaseInvoiceLine")
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", this.companyId)
      .execute();

    if (lines.length === 0) return;

    // Resolve item IDs from item codes
    const itemCodes = lines
      .map((l) => l.itemCode)
      .filter((code): code is string => code !== null);

    const itemMap = new Map<string, string>();
    if (itemCodes.length > 0) {
      const items = await tx
        .selectFrom("item")
        .select(["id", "readableId"])
        .where("readableId", "in", itemCodes)
        .where("companyId", "=", this.companyId)
        .execute();

      for (const item of items) {
        itemMap.set(item.readableId, item.id);
      }
    }

    // Resolve Carbon accounts through the integration's account mapping (a
    // Xero code never matches a Carbon account number). A code that maps to no
    // account, or to several, refuses the bill instead of guessing.
    const accountIdMap = new Map<string, string>();
    const accountCodes = new Set(
      lines
        .filter((l) => !(l.itemCode && itemMap.has(l.itemCode)))
        .map((l) => l.accountNumber)
        .filter((n): n is string => n !== null)
    );
    if (accountCodes.size > 0) {
      const mappings = await getAccountMappings(tx, {
        companyId: this.companyId,
        integration: this.provider.id
      });
      if (mappings.error) {
        throw new Error(`Failed to load account mappings: ${mappings.error}`);
      }
      const idsByCode = new Map<string, Set<string>>();
      for (const mapping of mappings.data ?? []) {
        if (!mapping.externalCode) continue;
        const ids = idsByCode.get(mapping.externalCode) ?? new Set<string>();
        ids.add(mapping.accountId);
        idsByCode.set(mapping.externalCode, ids);
      }
      const unresolved: string[] = [];
      for (const code of accountCodes) {
        const ids = [...(idsByCode.get(code) ?? [])];
        if (ids.length === 1) accountIdMap.set(code, ids[0]!);
        else unresolved.push(code);
      }
      if (unresolved.length > 0) {
        throw new JournalEntrySyncError({
          errorCode: "UNMAPPED_ACCOUNTS",
          message: `Cannot import Xero bill: Xero account ${unresolved.join(", ")} maps to no single Carbon account. Map it to exactly one Carbon account on the Account Mapping tab, then retry.`,
          warning: true,
          metadata: { xeroAccountCodes: unresolved }
        });
      }
    }

    // Get the invoice to get companyId and createdBy
    const invoice = await tx
      .selectFrom("purchaseInvoice")
      .select(["companyId", "createdBy", "exchangeRate"])
      .where("id", "=", invoiceId)
      .where("companyId", "=", this.companyId)
      .executeTakeFirstOrThrow();

    const rows = lines.map((line) => {
      const itemId = line.itemCode
        ? (itemMap.get(line.itemCode) ?? null)
        : null;

      return {
        invoiceId,
        companyId: invoice.companyId,
        createdBy: invoice.createdBy,
        description: line.description,
        quantity: line.quantity,
        supplierUnitPrice: line.unitPrice,
        itemId,
        accountId: line.accountNumber
          ? (accountIdMap.get(line.accountNumber) ?? null)
          : null,
        // No tax code (Phase 1): posting folds a pulled bill's tax into cost.
        taxPercent: line.taxPercent,
        supplierTaxAmount: line.taxAmount ?? 0,
        exchangeRate: invoice.exchangeRate,
        invoiceLineType: itemId ? ("Part" as const) : ("G/L Account" as const),
        supplierShippingCost: 0
      };
    });
    await tx.insertInto("purchaseInvoiceLine").values(rows).execute();
  }

  // =================================================================
  // 8. UPSERT REMOTE (Single + Batch)
  // =================================================================

  protected async upsertRemote(
    data: Omit<Xero.Invoice, "UpdatedDateUTC">,
    localId: string
  ): Promise<string> {
    const existingRemoteId = await this.getRemoteId(localId);
    const invoices = existingRemoteId
      ? [{ ...data, InvoiceID: existingRemoteId }]
      : [data];

    const result = await this.xeroProvider.request<{
      Invoices: Xero.Invoice[];
    }>("POST", "/Invoices?unitdp=4", {
      body: JSON.stringify({ Invoices: invoices })
    });

    if (result.error) {
      throwXeroApiError(
        existingRemoteId ? "update bill" : "create bill",
        result
      );
    }

    if (!result.data?.Invoices?.[0]?.InvoiceID) {
      throw new Error(
        "Xero API returned success but no InvoiceID was returned for bill"
      );
    }

    return result.data.Invoices[0].InvoiceID;
  }

  protected async upsertRemoteBatch(
    data: Array<{
      localId: string;
      payload: Omit<Xero.Invoice, "UpdatedDateUTC">;
    }>
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (data.length === 0) return result;

    const invoices: Xero.Invoice[] = [];
    const localIdOrder: string[] = [];

    for (const { localId, payload } of data) {
      const existingRemoteId = await this.getRemoteId(localId);
      invoices.push(
        existingRemoteId
          ? ({ ...payload, InvoiceID: existingRemoteId } as Xero.Invoice)
          : (payload as Xero.Invoice)
      );
      localIdOrder.push(localId);
    }

    const response = await this.xeroProvider.request<{
      Invoices: Xero.Invoice[];
    }>("POST", "/Invoices?unitdp=4", {
      body: JSON.stringify({ Invoices: invoices })
    });

    if (response.error) {
      throwXeroApiError("batch upsert bills", response);
    }

    if (!response.data?.Invoices) {
      throw new Error(
        "Xero API returned success but no Invoices array was returned for bills"
      );
    }

    for (let i = 0; i < response.data.Invoices.length; i++) {
      const returnedInvoice = response.data.Invoices[i];
      const localId = localIdOrder[i];
      if (returnedInvoice?.InvoiceID && localId) {
        result.set(localId, returnedInvoice.InvoiceID);
      }
    }

    return result;
  }
}
