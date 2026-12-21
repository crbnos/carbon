// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { documentValues, resolveTemplate } from "../template";
import { buildSalesInvoiceVars, type SalesInvoiceVarsProps } from "./blocks";
import type { SalesInvoicePDFProps } from "./SalesInvoicePDF";

/** What the invoice email shows: the same strings the PDF prints, after its edits. */
export type SalesInvoiceEmailSummary = {
  invoiceNumber: string;
  dateIssued: string;
  dateDue: string;
  paymentTerms: string;
  currency: string;
  subtotal: string;
  discount: string;
  addOns: string;
  shipping: string;
  tax: string;
  total: string;
};

/** The email's label/value values: the PDF's document vars with its value edits applied. */
export function salesInvoiceEmailSummary(
  props: SalesInvoiceVarsProps & Pick<SalesInvoicePDFProps, "template">
): SalesInvoiceEmailSummary {
  const vars = documentValues(
    resolveTemplate("salesInvoice", props.template).settings.valueEdits
  ).document(buildSalesInvoiceVars(props));
  return {
    invoiceNumber: vars["invoice.number"],
    dateIssued: vars["invoice.dateIssued"],
    dateDue: vars["invoice.dateDue"],
    paymentTerms: vars["invoice.paymentTerms"],
    currency: vars["invoice.currency"],
    subtotal: vars["invoice.subtotal"],
    discount: vars["invoice.discount"],
    addOns: vars["invoice.addOns"],
    shipping: vars["invoice.shipping"],
    tax: vars["invoice.tax"],
    total: vars["invoice.total"]
  };
}
