// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { JSONContent } from "@carbon/react";
import type { DocumentTemplate, ResolvedSection } from "../template";
import {
  documentValues,
  resolveTemplate,
  salesInvoiceTexts,
  type ValueCollector
} from "../template";
import type { AccountsReceivableBillingAddress, PDF } from "../types";
import type { PartNumberDisplay } from "../utils/part-number";
import {
  getMoneyFormatter,
  getRateFormatter,
  resolveRegistrationLine
} from "../utils/shared";
import type { TaxSummaryEntry } from "../utils/tax-summary";
import type { SalesInvoiceData, SalesInvoiceLocations } from "./blocks";
import { buildSalesInvoiceVars, salesInvoiceBlockRegistry } from "./blocks";
import { documentChrome } from "./blocks/documentChrome";
import { DocumentPage } from "./blocks/DocumentPage";

interface SalesInvoicePDFProps extends PDF {
  valueCollector?: ValueCollector;
  salesInvoice: Database["public"]["Views"]["salesInvoices"]["Row"];
  salesInvoiceLines: Database["public"]["Views"]["salesInvoiceLines"]["Row"][];
  salesOrderIds?: string[];
  salesInvoiceLocations: SalesInvoiceLocations;
  salesInvoiceShipment: Database["public"]["Tables"]["salesInvoiceShipment"]["Row"];
  accountsReceivableBillingAddress?: AccountsReceivableBillingAddress | null;
  companySettings?:
    | Database["public"]["Tables"]["companySettings"]["Row"]
    | null;
  paymentTerms: { id: string; name: string }[];
  shippingMethods: { id: string; name: string }[];
  shippingTerms: { id: string; name: string }[];
  terms: JSONContent;
  thumbnails?: Record<string, string | null>;
  /** Stored layout. When omitted, the default Sales Invoice layout is used. */
  template?: DocumentTemplate | null;
  /** Shared sections referenced by the template, keyed by id. */
  sections?: Record<string, ResolvedSection>;
  /** Settlement decimals from the document currency's row; null/omitted falls back to 2. */
  currencyDecimals?: number | null;
  /** The Edit document modal's unsaved display choice for every line. */
  partNumberDisplayDraft?: PartNumberDisplay;
  /** Tax per component and rate (`buildTaxSummary`); omitted prints the single tax row. */
  taxSummary?: TaxSummaryEntry[];
  /** The VAT clauses of the lines' tax codes. */
  invoiceMessages?: string[];
  /** The seller's tax number (`resolveSellerRegistration`). */
  sellerRegistration?: string | null;
}

const SalesInvoicePDF = ({
  valueCollector,
  accountsReceivableBillingAddress,
  company,
  companySettings,
  meta,
  salesInvoice,
  salesInvoiceShipment,
  salesInvoiceLines,
  salesInvoiceLocations,
  salesOrderIds,
  terms,
  paymentTerms,
  shippingMethods,
  shippingTerms,
  thumbnails,
  formats,
  currencyDecimals,
  template,
  sections = {},
  taxSummary = [],
  invoiceMessages = [],
  sellerRegistration = null,
  partNumberDisplayDraft
}: SalesInvoicePDFProps) => {
  const currencyCode = salesInvoice.currencyCode ?? company.baseCurrencyCode;
  const numberFormatter = getMoneyFormatter(formats, currencyDecimals);
  // The unit-price COLUMN is a rate, not a settlement amount — see
  // getRateFormatter. Totals/tax/shipping stay on numberFormatter.
  const rateFormatter = getRateFormatter(formats, currencyDecimals);

  const resolved = resolveTemplate("salesInvoice", template);
  const { theme, settings, footerSectionId } = resolved;

  const values = documentValues(settings.valueEdits, valueCollector);
  const vars = values.document(
    buildSalesInvoiceVars({
      salesInvoice,
      salesInvoiceLines,
      salesInvoiceLocations,
      salesInvoiceShipment,
      salesOrderIds,
      paymentTerms,
      shippingMethods,
      shippingTerms,
      company,
      currencyCode,
      formats,
      numberFormatter,
      sellerRegistration
    })
  );
  const chrome = documentChrome({
    texts: salesInvoiceTexts.document,
    template: resolved,
    vars,
    sections
  });
  const { documentTitle, documentNumber, headerOptions } = chrome;

  const registration = resolveRegistrationLine({
    company,
    footerSectionId,
    sections,
    settings,
    vars
  });

  // Header layout now lives on the global header section's config (not the
  // block), so every document shares one header configuration.

  const data: SalesInvoiceData = {
    company,
    companySettings,
    formats,
    salesInvoice,
    salesInvoiceLines,
    salesInvoiceLocations,
    salesInvoiceShipment,
    salesOrderIds,
    accountsReceivableBillingAddress,
    paymentTerms,
    shippingMethods,
    shippingTerms,
    terms,
    thumbnails,
    theme,
    sections,
    currencyCode,
    numberFormatter,
    rateFormatter,
    values,
    vars,
    headerOptions,
    taxSummary,
    invoiceMessages,
    sellerRegistration,
    documentTitle,
    documentNumber,
    partNumberDisplayDraft
  };

  return (
    <DocumentPage
      chrome={chrome}
      template={resolved}
      meta={meta}
      keywords="sales invoice"
      footerDocumentId={salesInvoice?.invoiceId}
      footerLabel={registration.label}
      showRegistrationLine={registration.show}
      registry={salesInvoiceBlockRegistry}
      data={data}
    />
  );
};

export default SalesInvoicePDF;
