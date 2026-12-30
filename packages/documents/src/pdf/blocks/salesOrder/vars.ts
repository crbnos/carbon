// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatPercent } from "@carbon/utils/format";
import type { MergeToken, RowVars } from "../../../template";
import {
  formatDocumentDate,
  formatDocumentQuantity,
  numberLocale
} from "../../../utils/formats";
import {
  getLineDescription,
  getLineDescriptionDetails,
  getLineTaxableSubtotal,
  getLineTotal,
  getTotal,
  lineCustomerPart
} from "../../../utils/sales-order";
import {
  addressVars,
  companyVars,
  incotermText,
  linePartNumberVars,
  str
} from "../textVars";
import type { SalesOrderData } from "./types";

/**
 * Merge-field variable map for a Sales Order. Tokens mirror
 * `SALES_ORDER_MERGE_FIELDS` in template/mergeFields.ts.
 */
export function buildSalesOrderVars(
  data: Pick<
    SalesOrderData,
    | "salesOrder"
    | "salesOrderLines"
    | "salesOrderLocations"
    | "company"
    | "currencyCode"
    | "formats"
    | "paymentTerms"
    | "shippingMethods"
    | "numberFormatter"
  >
): Record<MergeToken<"salesOrder">, string> {
  const so = data.salesOrder;
  const lines = data.salesOrderLines;
  const loc = data.salesOrderLocations;
  const money = (v: number) => data.numberFormatter.format(v);
  const date = (v: string | null | undefined) =>
    formatDocumentDate(v, data.formats);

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
  const shipping =
    lines.reduce((sum, line) => sum + (line.convertedShippingCost ?? 0), 0) +
    (so?.shippingCost ?? 0) * (so?.exchangeRate ?? 1);
  const hasTax = lines.some((line) => (line.taxPercent ?? 0) > 0);
  const tax = lines.reduce(
    (sum, line) => sum + getLineTaxableSubtotal(line) * (line.taxPercent ?? 0),
    0
  );

  return {
    "order.number": str(so?.salesOrderId),
    "order.date": date(so?.orderDate),
    "order.customerReference": str(so?.customerReference),
    "order.requestedDate": date(so?.receiptRequestedDate),
    "order.promisedDate": date(so?.receiptPromisedDate),
    "order.paymentTerms": str(
      data.paymentTerms?.find((term) => term.id === so?.paymentTermId)?.name
    ),
    "order.shippingMethod": str(
      data.shippingMethods?.find((method) => method.id === so?.shippingMethodId)
        ?.name
    ),
    "order.shippingTerms": str(so?.shippingTermName),
    "order.incoterm": incotermText(so?.incoterm, so?.incotermLocation),
    "order.currency": str(data.currencyCode),
    "order.subtotal": money(
      lines.reduce(
        (sum, line) =>
          sum + (line.saleQuantity ?? 0) * (line.convertedUnitPrice ?? 0),
        0
      )
    ),
    "order.addOns": hasAddOns ? money(addOns) : "",
    "order.shipping": shipping > 0 ? money(shipping) : "",
    "order.tax": hasTax ? money(tax) : "",
    "order.total": money(getTotal(lines, so)),
    ...addressVars("customer", {
      name: loc?.customerName,
      addressLine1: loc?.customerAddressLine1,
      addressLine2: loc?.customerAddressLine2,
      city: loc?.customerCity,
      stateProvince: loc?.customerStateProvince,
      postalCode: loc?.customerPostalCode,
      country: loc?.customerCountryName
    }),

    "customer.taxId": str(loc?.customerTaxId),
    "customer.vatNumber": str(loc?.customerVatNumber),
    "customer.eori": str(loc?.customerEori),
    ...addressVars("billTo", {
      name: loc?.paymentCustomerName,
      addressLine1: loc?.paymentAddressLine1,
      addressLine2: loc?.paymentAddressLine2,
      city: loc?.paymentCity,
      stateProvince: loc?.paymentStateProvince,
      postalCode: loc?.paymentPostalCode,
      country: loc?.paymentCountryName
    }),
    ...addressVars("shipTo", {
      name: loc?.shipToCustomerName,
      addressLine1: loc?.shipToAddressLine1,
      addressLine2: loc?.shipToAddressLine2,
      city: loc?.shipToCity,
      stateProvince: loc?.shipToStateProvince,
      postalCode: loc?.shipToPostalCode,
      country: loc?.shipToCountryName
    }),

    ...companyVars(data.company)
  };
}

type SalesOrderLine = SalesOrderData["salesOrderLines"][number];

/** A delivery schedule line's place among its schedule's deliveries, from 1. */
export type DeliveryPlace = { number: number; count: number };

/** `YYYY-MM-DD` dates compare as strings; a missing date sorts last. */
function compareDates(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

/**
 * Each delivery schedule line's place, by line id: the schedule's lines in
 * promised date order, then sort order. A line outside a schedule has none.
 */
export function salesOrderDeliveryPlaces(
  lines: readonly SalesOrderLine[]
): Map<string, DeliveryPlace> {
  const places = new Map<string, DeliveryPlace>();
  for (const schedule of deliverySchedulesOf(lines).values()) {
    schedule.forEach((line, index) => {
      places.set(line.id, { number: index + 1, count: schedule.length });
    });
  }
  return places;
}

/**
 * The lines in the order they print: each schedule's deliveries together, in
 * date order, where its first line sits, as the order screen groups them.
 * Other lines keep their place.
 */
export function salesOrderLinesInPrintOrder(
  lines: readonly SalesOrderLine[]
): SalesOrderLine[] {
  const schedules = deliverySchedulesOf(lines);
  const printed = new Set<string>();
  return lines.flatMap((line) => {
    const scheduleId = line.deliveryScheduleId;
    if (!scheduleId) return [line];
    if (printed.has(scheduleId)) return [];
    printed.add(scheduleId);
    return schedules.get(scheduleId) ?? [];
  });
}

/** The deliveries of each schedule, by promised date then sort order. */
function deliverySchedulesOf(
  lines: readonly SalesOrderLine[]
): Map<string, SalesOrderLine[]> {
  const schedules = new Map<string, SalesOrderLine[]>();
  for (const line of lines) {
    if (!line.deliveryScheduleId) continue;
    const schedule = schedules.get(line.deliveryScheduleId) ?? [];
    schedule.push(line);
    schedules.set(line.deliveryScheduleId, schedule);
  }
  for (const schedule of schedules.values()) {
    schedule.sort(
      (a, b) =>
        compareDates(a.promisedDate, b.promisedDate) ||
        (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    );
  }
  return schedules;
}

/**
 * A comment line prints only its description. `place` is the line's place in
 * its delivery schedule (`salesOrderDeliveryPlaces`).
 */
export function buildSalesOrderLineVars(
  line: SalesOrderLine,
  rowNumber: number,
  data: Pick<
    SalesOrderData,
    "numberFormatter" | "rateFormatter" | "formats" | "partNumberDisplayDraft"
  >,
  place?: DeliveryPlace
): RowVars<"salesOrder", "line"> {
  const money = (v: number) => data.numberFormatter.format(v);
  const positive = (v: number) => (v > 0 ? money(v) : "");
  const taxPercent = line.taxPercent ?? 0;
  const customerPart = lineCustomerPart(line);
  const common = {
    // The part numbers per the line's display choice.
    "line.description": str(
      getLineDescription(line, data.partNumberDisplayDraft, customerPart)
    ),
    "line.details": str(getLineDescriptionDetails(line)),
    ...linePartNumberVars({
      ours: line.itemReadableId,
      theirs: customerPart.id,
      theirsRevision: customerPart.revision
    })
  };

  if (line.salesOrderLineType === "Comment") {
    return {
      ...common,
      "line.number": "",
      "line.promisedDate": "",
      "line.deliveryNumber": "",
      "line.deliveryCount": "",
      "line.quantity": "",
      "line.unit": "",
      "line.unitPrice": "",
      "line.total": "",
      "line.shipping": "",
      "line.addOn": "",
      "line.nonTaxableAddOn": "",
      "line.taxPercent": "",
      "line.taxAmount": ""
    };
  }

  return {
    ...common,
    "line.number": String(rowNumber),
    "line.promisedDate": formatDocumentDate(line.promisedDate, data.formats),
    "line.deliveryNumber": place ? String(place.number) : "",
    "line.deliveryCount": place ? String(place.count) : "",
    "line.quantity": formatDocumentQuantity(line.saleQuantity, data.formats),
    "line.unit": line.unitOfMeasureCode ?? "EA",
    "line.unitPrice": data.rateFormatter.format(line.convertedUnitPrice ?? 0),
    "line.total": money(getLineTotal(line)),
    "line.shipping": positive(line.convertedShippingCost ?? 0),
    "line.addOn": positive(line.convertedAddOnCost ?? 0),
    "line.nonTaxableAddOn": positive(line.convertedNonTaxableAddOnCost ?? 0),
    "line.taxPercent":
      taxPercent > 0
        ? formatPercent(taxPercent, numberLocale(data.formats))
        : "",
    "line.taxAmount":
      taxPercent > 0 ? money(getLineTaxableSubtotal(line) * taxPercent) : ""
  };
}
