// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions
} from "../../../template";
import type {
  AccountsReceivableBillingAddress,
  Company,
  CompanySettings
} from "../../../types";
import type { DocumentFormats } from "../../../utils/formats";
import type { PartNumberDisplay } from "../../../utils/part-number";
import type { TaxSummaryEntry } from "../../../utils/tax-summary";

export type SalesOrderLocations =
  Database["public"]["Views"]["salesOrderLocations"]["Row"] & {
    customerTaxId?: string | null;
    customerVatNumber?: string | null;
  };

/** Everything a Sales Order block renderer might need. Mirrors SalesInvoiceData. */
export interface SalesOrderData {
  company: Company;
  companySettings?: CompanySettings | null;
  formats: DocumentFormats;
  salesOrder: Database["public"]["Views"]["salesOrders"]["Row"];
  salesOrderLines: Database["public"]["Views"]["salesOrderLines"]["Row"][];
  salesOrderLocations: SalesOrderLocations;
  accountsReceivableBillingAddress?: AccountsReceivableBillingAddress | null;
  paymentTerms: { id: string; name: string }[];
  shippingMethods: { id: string; name: string }[];
  terms: JSONContent;
  thumbnails?: Record<string, string | null>;
  theme: DocumentTheme;
  sections: Record<string, import("../../../template").ResolvedSection>;
  currencyCode: string | null;
  numberFormatter: Intl.NumberFormat;
  /** Unit-price COLUMN only — a rate, not a settlement amount. */
  rateFormatter: Intl.NumberFormat;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
  /** Tax per component and rate; printed in place of the tax row when two or more. */
  taxSummary: TaxSummaryEntry[];
  /** The printed document title, from the template's document texts. */
  documentTitle: string;
  /** The printed document number, from the template's document texts. */
  documentNumber?: string;
  /**
   * The Edit document modal's unsaved display choice for every line, on a
   * preview or download. Absent: each line prints its own choice.
   */
  partNumberDisplayDraft?: PartNumberDisplay;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: SalesOrderData;
}) => JSX.Element | null;
