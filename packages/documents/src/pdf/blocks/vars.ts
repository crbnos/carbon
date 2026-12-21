// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatPercent } from "@carbon/utils/format";
import type { MergeToken, RowVars } from "../../template";
import {
  formatDocumentDate,
  formatDocumentQuantity,
  numberLocale
} from "../../utils/formats";
import {
  getLineDescription,
  getLineDescriptionDetails,
  getLineDiscount,
  getLineGrossMerchandise,
  getLineTaxableSubtotal,
  getLineTotal,
  getTaxTotal,
  getTotal
} from "../../utils/sales-invoice";
import { getMoneyFormatter } from "../../utils/shared";
import {
  addressVars,
  companyVars,
  incotermText,
  linePartNumberVars,
  str
} from "./textVars";
import type { SalesInvoiceData } from "./types";

/** The `SalesInvoicePDF` props a Sales Invoice's merge fields read. */
export type SalesInvoiceVarsProps = Pick<
  SalesInvoiceData,
  | "salesInvoice"
  | "salesInvoiceLines"
  | "salesInvoiceLocations"
  | "salesInvoiceShipment"
  | "salesOrderIds"
  | "paymentTerms"
  | "shippingMethods"
  | "shippingTerms"
  | "company"
  | "formats"
> & {
  currencyDecimals?: number | null;
  sellerRegistration?: string | null;
};

/**
 * Build the merge-field variable map for a Sales Invoice. Tokens here must stay
 * in sync with `SALES_INVOICE_MERGE_FIELDS` in template/merge.ts (the catalog
 * the editor offers). Missing values resolve to "" so a token never prints raw.
 */
export function buildSalesInvoiceVars(
  data: SalesInvoiceVarsProps
): Record<MergeToken<"salesInvoice">, string> {
  const inv = data.salesInvoice;
  const lines = data.salesInvoiceLines;
  const loc = data.salesInvoiceLocations;
  const shipment = data.salesInvoiceShipment;
  const currencyCode = inv.currencyCode ?? data.company.baseCurrencyCode;
  const numberFormatter = getMoneyFormatter(
    data.formats,
    data.currencyDecimals
  );
  const money = (v: number) => numberFormatter.format(v);
  const date = (v: string | null | undefined) =>
    formatDocumentDate(v, data.formats);

  const discount = lines.reduce((sum, line) => sum + getLineDiscount(line), 0);
  const hasAddOns = lines.some(
    (line) =>
      (line.convertedAddOnCost ?? 0) > 0 ||
      (line.convertedNonTaxableAddOnCost ?? 0) > 0
  );
  const addOns = lines.reduce(
    (sum, line) =>
      sum +
      (line.convertedAddOnCost ?? 0) +
      (line.convertedNonTaxableAddOnCost ?? 0),
    0
  );
  const lineShipping = lines.reduce(
    (sum, line) => sum + (line.convertedShippingCost ?? 0),
    0
  );
  const shipping =
    lineShipping + (shipment?.shippingCost ?? 0) * (inv?.exchangeRate ?? 1);
  // Every tax on the invoice, the header shipping's included, so the tax row
  // adds up to the total (`getTotal`).
  const tax = inv
    ? getTaxTotal(lines, inv)
    : lines.reduce(
        (sum, line) =>
          sum + getLineTaxableSubtotal(line) * (line.taxPercent ?? 0),
        0
      );

  return {
    "invoice.number": str(inv?.invoiceId),
    "invoice.dateIssued": date(inv?.dateIssued),
    "invoice.dateDue": date(inv?.dateDue),
    "invoice.customerReference": str(inv?.customerReference),
    "invoice.currency": str(currencyCode),
    "invoice.salesOrders": (data.salesOrderIds ?? []).join(", "),
    "invoice.paymentTerms": str(
      data.paymentTerms?.find((term) => term.id === inv?.paymentTermId)?.name
    ),
    "invoice.shippingMethod": str(
      data.shippingMethods?.find(
        (method) => method.id === shipment?.shippingMethodId
      )?.name
    ),
    "invoice.shippingTerms": str(
      data.shippingTerms?.find((term) => term.id === shipment?.shippingTermId)
        ?.name
    ),
    "invoice.incoterm": incotermText(
      shipment?.incoterm,
      shipment?.incotermLocation
    ),
    "invoice.sellerTaxId": str(data.sellerRegistration),
    "invoice.subtotal": money(
      lines.reduce((sum, line) => sum + getLineGrossMerchandise(line), 0)
    ),
    "invoice.discount": discount !== 0 ? money(-discount) : "",
    "invoice.addOns": hasAddOns ? money(addOns) : "",
    "invoice.shipping": shipping > 0 ? money(shipping) : "",
    "invoice.tax": lines.some((line) => (line.taxPercent ?? 0) > 0)
      ? money(tax)
      : "",
    "invoice.total":
      inv && shipment ? money(getTotal(lines, inv, shipment)) : "",
    ...addressVars("customer", {
      name: loc?.invoiceCustomerName ?? loc?.customerName,
      addressLine1: loc?.invoiceAddressLine1 ?? loc?.customerAddressLine1,
      addressLine2: loc?.invoiceAddressLine2 ?? loc?.customerAddressLine2,
      city: loc?.invoiceCity ?? loc?.customerCity,
      stateProvince: loc?.invoiceStateProvince ?? loc?.customerStateProvince,
      postalCode: loc?.invoicePostalCode ?? loc?.customerPostalCode,
      country: loc?.invoiceCountryName ?? loc?.customerCountryName
    }),

    "customer.taxId": str(loc?.customerTaxId),
    "customer.vatNumber": str(loc?.customerVatNumber),
    "customer.eori": str(loc?.customerEori),
    "customer.contactName": str(loc?.contactName),
    "customer.contactEmail": str(loc?.contactEmail),
    ...addressVars("shipTo", {
      name: loc?.shipmentCustomerName,
      addressLine1: loc?.shipmentAddressLine1,
      addressLine2: loc?.shipmentAddressLine2,
      city: loc?.shipmentCity,
      stateProvince: loc?.shipmentStateProvince,
      postalCode: loc?.shipmentPostalCode,
      country: loc?.shipmentCountryName
    }),

    ...companyVars(data.company)
  };
}

/** A comment line prints only its description. */
export function buildSalesInvoiceLineVars(
  line: SalesInvoiceData["salesInvoiceLines"][number],
  rowNumber: number,
  data: Pick<
    SalesInvoiceData,
    "numberFormatter" | "rateFormatter" | "formats" | "partNumberDisplayDraft"
  >
): RowVars<"salesInvoice", "line"> {
  const money = (v: number) => data.numberFormatter.format(v);
  const common = {
    // The part numbers per the line's display choice.
    "line.description": str(
      getLineDescription(line, data.partNumberDisplayDraft)
    ),
    "line.details": str(getLineDescriptionDetails(line)),
    ...linePartNumberVars({
      ours: line.itemReadableId,
      theirs: line.customerPartId,
      theirsRevision: line.customerPartRevision
    })
  };

  if (line.invoiceLineType === "Comment") {
    return {
      ...common,
      "line.number": "",
      "line.quantity": "",
      "line.unit": "",
      "line.unitPrice": "",
      "line.discountPercent": "",
      "line.total": "",
      "line.shipping": "",
      "line.addOn": "",
      "line.nonTaxableAddOn": "",
      "line.taxAmount": "",
      "line.taxPercent": ""
    };
  }

  const addOn = line.convertedAddOnCost ?? 0;
  const nonTaxableAddOn = line.convertedNonTaxableAddOnCost ?? 0;
  const shipping = line.convertedShippingCost ?? 0;
  const taxPercent = line.taxPercent ?? 0;
  const discountPercent = line.discountPercent ?? 0;

  return {
    ...common,
    "line.number": String(rowNumber),
    "line.quantity": formatDocumentQuantity(line.quantity, data.formats),
    "line.unit": line.unitOfMeasureCode ?? "EA",
    "line.unitPrice": data.rateFormatter.format(line.convertedUnitPrice ?? 0),
    "line.discountPercent":
      discountPercent > 0
        ? formatPercent(-discountPercent, numberLocale(data.formats))
        : "",
    "line.total": money(getLineTotal(line)),
    "line.shipping": shipping > 0 ? money(shipping) : "",
    "line.addOn": addOn > 0 ? money(addOn) : "",
    "line.nonTaxableAddOn": nonTaxableAddOn > 0 ? money(nonTaxableAddOn) : "",
    "line.taxAmount":
      taxPercent > 0 ? money(getLineTaxableSubtotal(line) * taxPercent) : "",
    "line.taxPercent":
      taxPercent > 0
        ? formatPercent(taxPercent, numberLocale(data.formats))
        : ""
  };
}
