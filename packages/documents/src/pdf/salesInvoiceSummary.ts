// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { documentValues, resolveTemplate } from "../template";
import { getMoneyFormatter } from "../utils/shared";
import { buildSalesInvoiceVars } from "./blocks";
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

/** The `SalesInvoicePDF` props its document vars read. */
export type SalesInvoiceVarsProps = Pick<
  SalesInvoicePDFProps,
  | "salesInvoice"
  | "salesInvoiceLines"
  | "salesInvoiceLocations"
  | "salesInvoiceShipment"
  | "salesOrderIds"
  | "paymentTerms"
  | "shippingMethods"
  | "shippingTerms"
  | "company"
  | "locale"
  | "currencyDecimals"
  | "sellerRegistration"
  | "template"
>;

/** The input of `buildSalesInvoiceVars`, as the PDF derives it from its props. */
export function salesInvoiceVarsInput(
  props: SalesInvoiceVarsProps
): Parameters<typeof buildSalesInvoiceVars>[0] {
  return {
    salesInvoice: props.salesInvoice,
    salesInvoiceLines: props.salesInvoiceLines,
    salesInvoiceLocations: props.salesInvoiceLocations,
    salesInvoiceShipment: props.salesInvoiceShipment,
    salesOrderIds: props.salesOrderIds,
    paymentTerms: props.paymentTerms,
    shippingMethods: props.shippingMethods,
    shippingTerms: props.shippingTerms,
    company: props.company,
    currencyCode:
      props.salesInvoice.currencyCode ?? props.company.baseCurrencyCode,
    locale: props.locale,
    numberFormatter: getMoneyFormatter(props.locale, props.currencyDecimals),
    sellerRegistration: props.sellerRegistration ?? null
  };
}

/** The email's label/value values: the PDF's document vars with its value edits applied. */
export function salesInvoiceEmailSummary(
  props: SalesInvoiceVarsProps
): SalesInvoiceEmailSummary {
  const vars = documentValues(
    resolveTemplate("salesInvoice", props.template).settings.valueEdits
  ).document(buildSalesInvoiceVars(salesInvoiceVarsInput(props)));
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
