// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../template";
import type {
  AccountsReceivableBillingAddress,
  Company,
  CompanySettings
} from "../../types";
import type { DocumentFormats } from "../../utils/formats";
import type { PartNumberDisplay } from "../../utils/part-number";
import type { TaxSummaryEntry } from "../../utils/tax-summary";

export type SalesInvoiceLocations =
  Database["public"]["Views"]["salesInvoiceLocations"]["Row"] & {
    customerTaxId?: string | null;
    customerVatNumber?: string | null;
    /** The invoice's contact (`invoiceCustomerContactId`), resolved by the loader. */
    contactName?: string | null;
    contactEmail?: string | null;
  };

/**
 * Everything a Sales Invoice block renderer might need. Built-in blocks read
 * from this; the driver builds it once and hands the same object to every
 * block, so there is no per-section prop drilling.
 */
export interface SalesInvoiceData {
  company: Company;
  companySettings?: CompanySettings | null;
  formats: DocumentFormats;
  salesInvoice: Database["public"]["Views"]["salesInvoices"]["Row"];
  salesInvoiceLines: Database["public"]["Views"]["salesInvoiceLines"]["Row"][];
  salesInvoiceLocations: SalesInvoiceLocations;
  salesInvoiceShipment: Database["public"]["Tables"]["salesInvoiceShipment"]["Row"];
  salesOrderIds?: string[];
  accountsReceivableBillingAddress?: AccountsReceivableBillingAddress | null;
  paymentTerms: { id: string; name: string }[];
  shippingMethods: { id: string; name: string }[];
  shippingTerms: { id: string; name: string }[];
  terms: JSONContent;
  thumbnails?: Record<string, string | null>;
  /** Customizable color palette for the document. */
  theme: DocumentTheme;
  /** Resolved shared sections referenced by `shared` blocks, keyed by id. */
  sections: Record<string, ResolvedSection>;
  /** Precomputed display helpers (built once in the driver). */
  currencyCode: string | null;
  numberFormatter: Intl.NumberFormat;
  /** Unit-price COLUMN only — a rate, not a settlement amount. */
  rateFormatter: Intl.NumberFormat;
  /** Merge-field values, keyed by token (e.g. `invoice.number`). */
  vars: Record<string, string>;
  values: DocumentValues;
  /** Resolved header layout (from the global header section's config). */
  headerOptions: HeaderOptions;
  /**
   * One entry per tax component and rate, adding up to the printed tax. The
   * summary prints them in place of the single tax row when there are two
   * or more.
   */
  taxSummary: TaxSummaryEntry[];
  /** The VAT clauses of the lines' tax codes, printed under the totals. */
  invoiceMessages: string[];
  /** The seller's tax number for its own country, else `company.taxId`. */
  sellerRegistration: string | null;
  /** The printed document title, from the template's document texts. */
  documentTitle: string;
  /** The printed document number; absent when the user hid it. */
  documentNumber?: string;
  /**
   * The Edit document modal's unsaved display choice for every line, on a
   * preview or download. Absent: each line prints its own choice.
   */
  partNumberDisplayDraft?: PartNumberDisplay;
}

/**
 * A block renderer is a pure function of the (block, data) pair. Built-in
 * renderers ignore `block` beyond its identity; extension renderers narrow
 * `block` by its `type` discriminant.
 */
export type BlockRenderer<D> = (args: {
  block: DocumentBlock;
  data: D;
}) => JSX.Element | null;
