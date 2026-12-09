// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { parseAbsolute } from "@internationalized/date";
import z from "zod";
import type { TaxDirection, TaxRateOption } from "../../core/tax-mapping";

/**
 * Sage Business Cloud Accounting API v3.1 wire types and lightweight helpers.
 * Pure module — no HTTP, no DB, no provider imports — so both `provider.ts` and
 * `entities/*` can import from here without cycles.
 */

export const SageProviderMetadataSchema = z.object({
  tenantId: z.string().min(1),
  tenantName: z.string().optional(),
  country: z.string().optional()
});

export type SageProviderMetadata = z.infer<typeof SageProviderMetadataSchema>;

export namespace Sage {
  export interface Ref {
    id: string;
    displayed_as?: string;
    $path?: string;
  }

  export interface ListEnvelope<T> {
    $total?: number;
    $page?: number;
    $next?: string | null;
    $back?: string | null;
    $itemsPerPage?: number;
    $items?: T[];
  }

  export interface Business {
    id: string;
    displayed_as?: string;
    name?: string;
    country?: Ref | null;
    is_demo?: boolean;
    created_at?: string;
    updated_at?: string;
  }

  export interface FinancialSettings {
    base_currency?: Ref | null;
    multi_currency_enabled?: boolean;
    use_live_exchange_rates?: boolean;
  }

  export interface LedgerAccount {
    id: string;
    displayed_as?: string;
    $path?: string;
    name?: string;
    display_name?: string;
    nominal_code?: number | string | null;
    included_in_chart?: boolean;
    ledger_account_type?: Ref | null;
    ledger_account_group?: Ref | null;
    visible_scopes?: string[];
    is_control_account?: boolean;
    control_name?: string | null;
    tax_rate?: Ref | null;
    updated_at?: string;
  }

  export interface TaxRate {
    id: string;
    displayed_as?: string;
    name?: string;
    agency?: string | null;
    /** 0–100 scale (e.g. 20.0 for 20%). */
    percentage?: number | string | null;
    percentages?: Array<{
      percentage?: number | string | null;
      from_date?: string | null;
      to_date?: string | null;
    }>;
    is_visible?: boolean;
    is_combined_rate?: boolean;
    editable?: boolean;
    deletable?: boolean;
  }

  export interface BankAccount {
    id: string;
    displayed_as?: string;
    bank_account_details?: {
      account_name?: string;
      account_number?: string;
    };
    ledger_account?: Ref | null;
    main_address?: Address | null;
    updated_at?: string;
  }

  export interface PaymentMethod {
    id: string;
    displayed_as?: string;
  }

  export interface SalesPriceType {
    id: string;
    displayed_as?: string;
    name?: string;
    active?: boolean;
  }

  export interface Address {
    id?: string;
    displayed_as?: string;
    address_line_1?: string | null;
    address_line_2?: string | null;
    city?: string | null;
    region?: string | null;
    postal_code?: string | null;
    country_id?: string | null;
    country?: Ref | null;
  }

  export interface ContactPerson {
    id?: string;
    displayed_as?: string;
    name?: string | null;
    email?: string | null;
    telephone?: string | null;
    mobile?: string | null;
  }

  export type ContactTypeId = "CUSTOMER" | "VENDOR";

  export interface Contact {
    id: string;
    displayed_as?: string;
    name: string;
    reference?: string | null;
    tax_number?: string | null;
    credit_limit?: number | string | null;
    contact_types?: Ref[];
    currency?: Ref | null;
    main_address?: Address | null;
    main_contact_person?: ContactPerson | null;
    created_at?: string;
    updated_at?: string;
  }

  export interface ContactPayload {
    name: string;
    contact_type_ids: ContactTypeId[];
    reference?: string;
    tax_number?: string;
    credit_limit?: number;
    currency_id?: string;
    main_contact_person?: {
      name?: string;
      email?: string;
      telephone?: string;
      mobile?: string;
    };
    main_address?: {
      address_line_1?: string;
      address_line_2?: string;
      city?: string;
      region?: string;
      postal_code?: string;
      country_id?: string;
    };
  }

  export interface SalesPrice {
    price: number;
    price_includes_tax?: boolean;
    product_sales_price_type_id: string;
  }

  export interface Product {
    id: string;
    displayed_as?: string;
    item_code?: string | null;
    description?: string | null;
    cost_price?: number | string | null;
    sales_prices?: Array<{
      id?: string;
      price?: number | string | null;
      price_includes_tax?: boolean;
      product_sales_price_type?: Ref | null;
    }>;
    sales_ledger_account?: Ref | null;
    purchase_ledger_account?: Ref | null;
    sales_tax_rate?: Ref | null;
    purchase_tax_rate?: Ref | null;
    active?: boolean;
    created_at?: string;
    updated_at?: string;
  }

  export interface ProductPayload {
    description: string;
    sales_ledger_account_id: string;
    purchase_ledger_account_id: string;
    item_code?: string;
    cost_price?: number;
    sales_tax_rate_id?: string;
    purchase_tax_rate_id?: string;
    sales_prices?: SalesPrice[];
  }

  export interface InvoiceLine {
    id?: string;
    description?: string | null;
    quantity?: number | string | null;
    unit_price?: number | string | null;
    net_amount?: number | string | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
    ledger_account?: Ref | null;
    tax_rate?: Ref | null;
    product?: Ref | null;
  }

  export interface InvoiceLinePayload {
    description: string;
    ledger_account_id: string;
    quantity: number;
    unit_price: number;
    tax_rate_id?: string;
    tax_amount?: number;
    product_id?: string;
    discount_amount?: number;
    discount_percentage?: number;
  }

  export interface SalesInvoice {
    id: string;
    displayed_as?: string;
    invoice_number?: string | null;
    contact_name?: string | null;
    contact_reference?: string | null;
    reference?: string | null;
    date?: string | null;
    due_date?: string | null;
    net_amount?: number | string | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
    total_paid?: number | string | null;
    outstanding_amount?: number | string | null;
    status?: Ref | null;
    contact?: Ref | null;
    currency?: Ref | null;
    exchange_rate?: number | string | null;
    invoice_lines?: InvoiceLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface SalesInvoicePayload {
    contact_id: string;
    date: string;
    due_date?: string;
    invoice_number?: string;
    reference?: string;
    contact_reference?: string;
    currency_id?: string;
    exchange_rate?: number;
    notes?: string;
    invoice_lines: InvoiceLinePayload[];
  }

  export interface PurchaseInvoice {
    id: string;
    displayed_as?: string;
    reference?: string | null;
    vendor_reference?: string | null;
    date?: string | null;
    due_date?: string | null;
    net_amount?: number | string | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
    total_paid?: number | string | null;
    outstanding_amount?: number | string | null;
    status?: Ref | null;
    contact?: Ref | null;
    currency?: Ref | null;
    exchange_rate?: number | string | null;
    invoice_lines?: InvoiceLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface PurchaseInvoicePayload {
    contact_id: string;
    date: string;
    due_date?: string;
    reference?: string;
    vendor_reference?: string;
    currency_id?: string;
    exchange_rate?: number;
    notes?: string;
    invoice_lines: InvoiceLinePayload[];
  }

  export interface JournalLine {
    id?: string;
    ledger_account?: Ref | null;
    details?: string | null;
    debit?: number | string | null;
    credit?: number | string | null;
    tax_rate?: Ref | null;
    total?: number | string | null;
  }

  export interface JournalLinePayload {
    ledger_account_id: string;
    debit: number;
    credit: number;
    details?: string;
    tax_rate_id?: string;
    include_on_tax_return?: boolean;
  }

  export interface Journal {
    id: string;
    displayed_as?: string;
    $path?: string;
    date?: string | null;
    reference?: string | null;
    description?: string | null;
    total?: number | string | null;
    journal_code?: Ref | null;
    journal_lines?: JournalLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface JournalPayload {
    date: string;
    reference: string;
    description?: string;
    journal_lines: JournalLinePayload[];
  }

  export type ContactPaymentTransactionTypeId =
    | "CUSTOMER_RECEIPT"
    | "VENDOR_PAYMENT"
    | "CUSTOMER_REFUND"
    | "VENDOR_REFUND";

  export interface AllocatedArtefact {
    id?: string;
    artefact?: Ref | null;
    amount?: number | string | null;
    discount?: number | string | null;
  }

  export interface ContactPayment {
    id: string;
    displayed_as?: string;
    transaction_type?: Ref | null;
    contact?: Ref | null;
    bank_account?: Ref | null;
    payment_method?: Ref | null;
    date?: string | null;
    total_amount?: number | string | null;
    reference?: string | null;
    currency?: Ref | null;
    exchange_rate?: number | string | null;
    allocated_artefacts?: AllocatedArtefact[];
    created_at?: string;
    updated_at?: string;
  }

  export interface ContactPaymentPayload {
    transaction_type_id: ContactPaymentTransactionTypeId;
    contact_id: string;
    bank_account_id: string;
    payment_method_id: string;
    date: string;
    total_amount: number;
    reference?: string;
    currency_id?: string;
    exchange_rate?: number;
    allocated_artefacts?: Array<{
      artefact_id: string;
      amount: number;
      discount?: number;
    }>;
  }

  export type CreditNoteLine = InvoiceLine;
  export type CreditNoteLinePayload = InvoiceLinePayload;

  export interface SalesCreditNote {
    id: string;
    displayed_as?: string;
    credit_note_number?: string | null;
    contact_name?: string | null;
    contact_reference?: string | null;
    reference?: string | null;
    date?: string | null;
    net_amount?: number | string | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
    outstanding_amount?: number | string | null;
    status?: Ref | null;
    contact?: Ref | null;
    currency?: Ref | null;
    exchange_rate?: number | string | null;
    credit_note_lines?: CreditNoteLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface SalesCreditNotePayload {
    contact_id: string;
    date: string;
    reference?: string;
    contact_reference?: string;
    currency_id?: string;
    exchange_rate?: number;
    notes?: string;
    credit_note_lines: CreditNoteLinePayload[];
  }

  export interface PurchaseCreditNote {
    id: string;
    displayed_as?: string;
    reference?: string | null;
    vendor_reference?: string | null;
    date?: string | null;
    net_amount?: number | string | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
    outstanding_amount?: number | string | null;
    status?: Ref | null;
    contact?: Ref | null;
    currency?: Ref | null;
    exchange_rate?: number | string | null;
    credit_note_lines?: CreditNoteLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface PurchaseCreditNotePayload {
    contact_id: string;
    date: string;
    reference?: string;
    vendor_reference?: string;
    currency_id?: string;
    exchange_rate?: number;
    notes?: string;
    credit_note_lines: CreditNoteLinePayload[];
  }

  export type OtherPaymentTransactionTypeId = "OTHER_PAYMENT" | "OTHER_RECEIPT";

  export interface OtherPaymentLine {
    id?: string;
    ledger_account?: Ref | null;
    details?: string | null;
    net_amount?: number | string | null;
    tax_rate?: Ref | null;
    tax_amount?: number | string | null;
    total_amount?: number | string | null;
  }

  export interface OtherPaymentLinePayload {
    ledger_account_id: string;
    details?: string;
    net_amount: number;
    tax_rate_id?: string;
    tax_amount?: number;
    total_amount: number;
  }

  export interface OtherPayment {
    id: string;
    displayed_as?: string;
    transaction_type?: Ref | null;
    bank_account?: Ref | null;
    contact?: Ref | null;
    payment_method?: Ref | null;
    date?: string | null;
    reference?: string | null;
    total_amount?: number | string | null;
    payment_lines?: OtherPaymentLine[];
    created_at?: string;
    updated_at?: string;
  }

  export interface OtherPaymentPayload {
    transaction_type_id: OtherPaymentTransactionTypeId;
    bank_account_id: string;
    contact_id?: string;
    payment_method_id?: string;
    date: string;
    reference?: string;
    total_amount: number;
    payment_lines: OtherPaymentLinePayload[];
  }
}

/**
 * Parse an ISO-8601 timestamp returned by Sage (`updated_at` / `created_at`)
 * into a UTC instant without JS `Date` string-parsing heuristics.
 */
export function parseSageTimestamp(
  value: string | null | undefined
): Date | null {
  if (!value) return null;
  try {
    return parseAbsolute(value, "UTC").toDate();
  } catch {
    return null;
  }
}

/**
 * Convert Sage `/tax_rates` responses (0–100 percentage scale) into Carbon's
 * normalized `TaxRateOption[]` (0–1 fraction) per direction. Invisible rates
 * (`is_visible === false`) are excluded.
 */
export function toSageTaxRateOptions(args: {
  sales: ReadonlyArray<Sage.TaxRate>;
  purchase: ReadonlyArray<Sage.TaxRate>;
}): TaxRateOption[] {
  const mapList = (
    rates: ReadonlyArray<Sage.TaxRate>,
    direction: TaxDirection
  ): TaxRateOption[] =>
    rates.flatMap((rate) => {
      if (!rate.id || rate.is_visible === false) return [];
      const rawPct = rate.percentage ?? rate.percentages?.[0]?.percentage ?? 0;
      const pct = Number(rawPct);
      if (!Number.isFinite(pct)) return [];
      return [
        {
          id: rate.id,
          name: rate.name || rate.displayed_as || rate.id,
          rate: pct / 100,
          direction
        }
      ];
    });

  return [
    ...mapList(args.sales, "sales"),
    ...mapList(args.purchase, "purchase")
  ];
}

// /********************************************************\
// *         Composite Payment Sync Entity IDs              *
// \********************************************************/

const BILL_PAYMENT_PREFIX = "bill:";

/** Composite entity id for a Sage AR payment allocation: `<invoiceId>:<paymentId>`. */
export function getSagePaymentSyncEntityId(
  invoiceRemoteId: string,
  paymentRemoteId: string
): string {
  return `${invoiceRemoteId}:${paymentRemoteId}`;
}

/** Composite entity id for a Sage AP payment allocation: `bill:<billId>:<paymentId>`. */
export function getSageBillPaymentSyncEntityId(
  billRemoteId: string,
  paymentRemoteId: string
): string {
  return `${BILL_PAYMENT_PREFIX}${billRemoteId}:${paymentRemoteId}`;
}

/** Parse a composite Sage payment entity id back to family, document id, and payment id. */
export function parseSagePaymentSyncEntityId(entityId: string): {
  family: "ar" | "ap";
  documentRemoteId: string;
  paymentRemoteId: string;
} | null {
  const isAp = entityId.startsWith(BILL_PAYMENT_PREFIX);
  const body = isAp ? entityId.slice(BILL_PAYMENT_PREFIX.length) : entityId;
  const sep = body.indexOf(":");
  if (sep <= 0 || sep === body.length - 1) return null;
  return {
    family: isAp ? "ap" : "ar",
    documentRemoteId: body.slice(0, sep),
    paymentRemoteId: body.slice(sep + 1)
  };
}
