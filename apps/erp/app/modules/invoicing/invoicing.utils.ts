// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  round,
  applyRate,
  deriveRate,
  EPSILON,
  equals
} from "@carbon/database/precision";
import { memoAmounts } from "@carbon/database/tax-components";
import {
  HAND_POSTED_HOLDS,
  type InvoiceAutomation,
  invoiceAutomationPosts
} from "@carbon/utils/rental-invoice-plan";
import { parseAbsolute, parseDate } from "@internationalized/date";
import { msg } from "@lingui/core/macro";
import { flatChargeShare } from "../shared/shared.utils";

/** The fields of a sales invoice line its amounts are built from. */
export type SalesInvoiceLineMoney = {
  quantity: number | null;
  netUnitPrice: number | null;
  convertedNetUnitPrice: number | null;
  addOnCost: number | null;
  convertedAddOnCost: number | null;
  nonTaxableAddOnCost: number | null;
  convertedNonTaxableAddOnCost: number | null;
  shippingCost: number | null;
  convertedShippingCost: number | null;
  taxPercent: number | null;
};

/**
 * A sales invoice line's amounts, in base currency and in the invoice's own
 * currency. Merchandise is NET of the line discount, as in the
 * `salesInvoices` view; add-ons and line shipping are not discounted. Tax is
 * on merchandise, add-ons and line shipping, not on the non-taxable add-on.
 */
export function salesInvoiceLineAmounts(line: SalesInvoiceLineMoney) {
  const quantity = line.quantity ?? 0;
  const taxPercent = line.taxPercent ?? 0;

  const merchandise = (line.netUnitPrice ?? 0) * quantity;
  const taxable =
    merchandise + (line.addOnCost ?? 0) + (line.shippingCost ?? 0);
  const subtotal = taxable + (line.nonTaxableAddOnCost ?? 0);
  const tax = taxPercent * taxable;

  const customerMerchandise = (line.convertedNetUnitPrice ?? 0) * quantity;
  const customerTaxable =
    customerMerchandise +
    (line.convertedAddOnCost ?? 0) +
    (line.convertedShippingCost ?? 0);
  const customerSubtotal =
    customerTaxable + (line.convertedNonTaxableAddOnCost ?? 0);
  const customerTax = taxPercent * customerTaxable;

  return {
    merchandise,
    subtotal,
    tax,
    total: subtotal + tax,
    customerMerchandise,
    customerSubtotal,
    customerTax,
    customerTotal: customerSubtotal + customerTax
  };
}

/** The flat charges of an order line, billed once across its invoices. */
export const ORDER_LINE_CHARGE_FIELDS = [
  "addOnCost",
  "nonTaxableAddOnCost",
  "shippingCost"
] as const;
type OrderLineChargeField = (typeof ORDER_LINE_CHARGE_FIELDS)[number];

/**
 * What the invoice's sales orders still hold that this invoice could bill,
 * read by `getSalesInvoicePostFacts`. "Billed" counts every other non-voided
 * invoice of the order, drafts included, as the order conversion counts it
 * (`billedSalesOrderCharges`).
 */
export type SalesInvoicePostFacts = {
  orderLines: {
    salesOrderLineId: string;
    /**
     * The order line's unit price: a stored 0 was agreed on the order; null
     * means it was never priced.
     */
    unitPrice: number | null;
    orderedQuantity: number;
    /** `quantityToInvoice`: ordered less what posted invoices billed. */
    remainingQuantity: number;
    /**
     * What other invoices not yet posted (Draft, or Pending while a post runs)
     * already bill of it: it is not in `remainingQuantity` yet.
     */
    unpostedQuantity: number;
    /** How many other non-voided invoices bill this order line. */
    otherInvoices: number;
    /**
     * A contract made from the order bills this line (a line of a Draft or
     * Active contract points at it), so no invoice should. Read from the
     * contract, not the order line's `invoicedComplete`, which posting can
     * set while some is left.
     */
    billedByContract: boolean;
    charges: Record<OrderLineChargeField, { charge: number; billed: number }>;
  }[];
  orders: {
    salesOrderId: string;
    readableId: string;
    /** The order's shipping no other invoice bills. */
    unbilledShipping: number;
  }[];
  /**
   * Today's rate for the invoice's currency (`get_exchange_rate`), or null
   * when it could not be read.
   */
  currentExchangeRate: number | null;
};

export type SalesInvoicePostCheckLine = {
  id: string | null;
  invoiceLineType: string | null;
  quantity: number | null;
  unitPrice: number | null;
  salesOrderId: string | null;
  salesOrderLineId: string | null;
  addOnCost: number | null;
  nonTaxableAddOnCost: number | null;
  shippingCost: number | null;
};

/**
 * Something on a draft invoice that is almost always a mistake, shown before
 * posting because a posted invoice cannot be edited. Each one is a fact, not
 * a guess: a missing price, a line that bills nothing, more than the order
 * has left to invoice, an order line a contract bills, a charge on the order
 * this invoice leaves off, or a
 * foreign currency at 1 when today's rate is not. A $0 shipping total on its
 * own is NOT a check — free and buyer-paid freight are normal — so the
 * summary shows it without flagging it.
 */
export type SalesInvoicePostCheck =
  | { type: "noQuantity"; lineId: string }
  | { type: "noPrice"; lineId: string }
  | { type: "overInvoiced"; lineId: string; remainingQuantity: number }
  | { type: "billedByContract"; lineId: string }
  | { type: "orderChargesLeftOff"; lineId: string; amount: number }
  | {
      type: "orderShippingLeftOff";
      salesOrderReadableId: string;
      amount: number;
    }
  | { type: "exchangeRateNotSet"; currencyCode: string; currentRate: number };

export function salesInvoicePostChecks({
  lines,
  shippingCost,
  currencyCode,
  exchangeRate,
  baseCurrencyCode,
  decimals,
  facts
}: {
  lines: SalesInvoicePostCheckLine[];
  /** The invoice's own shipping (its Shipping section), base currency. */
  shippingCost: number;
  currencyCode: string | null;
  exchangeRate: number | null;
  baseCurrencyCode: string | null;
  /** The base currency's settlement decimals, as the order conversion uses. */
  decimals: number;
  facts: SalesInvoicePostFacts | null;
}): SalesInvoicePostCheck[] {
  const checks: SalesInvoicePostCheck[] = [];
  // A quantity share rounds to the minor unit, so N shares of one charge can
  // leave up to half a minor unit each unbilled.
  const halfMinorUnit = 10 ** -decimals / 2;
  const orderLines = new Map(
    (facts?.orderLines ?? []).map((line) => [line.salesOrderLineId, line])
  );
  // Lines that bill one order line are judged together: a line split in two
  // shares the order line's quantity and charges.
  const byOrderLine = new Map<string, SalesInvoicePostCheckLine[]>();
  // Shipping billed on a line beyond its order line's own share can be the
  // order's freight put on the line instead of the Shipping section. It
  // covers only that line's order; shipping on a line from no order covers
  // every order, like the Shipping section.
  const lineShippingSurplus = new Map<string, number>();
  let unlinkedLineShipping = 0;
  // The orders this invoice bills goods from: a credit or return invoice is
  // not where an order's freight is billed.
  const billingOrders = new Set<string>();

  for (const line of lines) {
    // A Comment line carries no charge.
    if (!line.id || line.invoiceLineType === "Comment") continue;
    const quantity = line.quantity ?? 0;

    const orderLine = line.salesOrderLineId
      ? orderLines.get(line.salesOrderLineId)
      : undefined;

    if (quantity > 0 && line.salesOrderId) billingOrders.add(line.salesOrderId);

    if (quantity === 0) {
      checks.push({ type: "noQuantity", lineId: line.id });
    } else if (
      (line.unitPrice ?? 0) === 0 &&
      orderLine?.unitPrice !== 0 &&
      // Without the order's facts a line from an order cannot be told apart
      // from an agreed $0, so it is not guessed at.
      !(line.salesOrderLineId && !facts)
    ) {
      // The unit price, not the line amount: an add-on or line shipping can
      // hide a missing price. A 100% discount keeps its list price. A $0 its
      // order line also has is what the order agreed, not a price forgotten
      // on the invoice.
      checks.push({ type: "noPrice", lineId: line.id });
    }

    if (line.salesOrderLineId && orderLine) {
      byOrderLine.set(line.salesOrderLineId, [
        ...(byOrderLine.get(line.salesOrderLineId) ?? []),
        line
      ]);
    } else if (line.salesOrderId) {
      // A line from an order with no order line to share against: all its
      // shipping is that order's.
      lineShippingSurplus.set(
        line.salesOrderId,
        (lineShippingSurplus.get(line.salesOrderId) ?? 0) +
          Math.max(0, line.shippingCost ?? 0)
      );
    } else {
      unlinkedLineShipping += Math.max(0, line.shippingCost ?? 0);
    }
  }

  for (const [salesOrderLineId, group] of byOrderLine) {
    const orderLine = orderLines.get(salesOrderLineId)!;
    // The group's warnings go on the line that bills the most of it.
    const lineId = group.reduce((most, line) =>
      (line.quantity ?? 0) > (most.quantity ?? 0) ? line : most
    ).id!;
    const quantity = group.reduce((sum, line) => sum + (line.quantity ?? 0), 0);
    // A credit (negative quantity) takes back what was billed: neither a
    // double charge nor a charge left off.
    if (quantity <= 0) continue;

    const available = orderLine.remainingQuantity - orderLine.unpostedQuantity;
    if (orderLine.billedByContract) {
      // The order still reads its quantity as left to invoice, but a
      // contract made from it bills the line.
      checks.push({ type: "billedByContract", lineId });
    } else if (quantity > available + EPSILON) {
      checks.push({
        type: "overInvoiced",
        lineId,
        remainingQuantity: Math.max(0, available)
      });
    }

    // Each flat charge is billed by quantity share, the rest on the invoice
    // that bills the last of the quantity: `flatChargeShare` with the posted
    // remaining quantity, exactly as the order and shipment conversions call
    // it, so an untouched converted invoice is never flagged.
    let leftOff = 0;
    const rounding = halfMinorUnit * (orderLine.otherInvoices + 1);
    const salesOrderId = group[0]!.salesOrderId;
    for (const field of ORDER_LINE_CHARGE_FIELDS) {
      const { charge, billed } = orderLine.charges[field];
      const expected = flatChargeShare({
        charge,
        billed,
        quantity,
        remainingQuantity: orderLine.remainingQuantity,
        orderedQuantity: orderLine.orderedQuantity,
        decimals
      });
      const actual = group.reduce((sum, line) => sum + (line[field] ?? 0), 0);
      if (expected - actual > rounding + EPSILON) leftOff += expected - actual;
      if (field === "shippingCost" && salesOrderId) {
        lineShippingSurplus.set(
          salesOrderId,
          (lineShippingSurplus.get(salesOrderId) ?? 0) +
            Math.max(0, actual - expected)
        );
      }
    }
    // A line a contract bills should come off the invoice, not bill more.
    if (leftOff > EPSILON && !orderLine.billedByContract) {
      checks.push({ type: "orderChargesLeftOff", lineId, amount: leftOff });
    }
  }

  // The invoice's shipping counts against every order it bills, as another
  // invoice's does in `billedSalesOrderCharges`, so the check and the order
  // conversion agree on what is billed.
  const covered = shippingCost + unlinkedLineShipping;
  for (const order of facts?.orders ?? []) {
    if (!billingOrders.has(order.salesOrderId)) continue;
    const leftOff =
      order.unbilledShipping -
      covered -
      (lineShippingSurplus.get(order.salesOrderId) ?? 0);
    if (leftOff > EPSILON) {
      checks.push({
        type: "orderShippingLeftOff",
        salesOrderReadableId: order.readableId,
        amount: leftOff
      });
    }
  }

  // Document `exchangeRate` is foreign units per base unit. A foreign currency
  // at exactly 1 is a rate never set, unless today's rate is 1 too (a
  // currency pegged to the base); an unread rate decides nothing.
  const currentRate = facts?.currentExchangeRate ?? null;
  if (
    currencyCode &&
    baseCurrencyCode &&
    currencyCode !== baseCurrencyCode &&
    Math.abs((exchangeRate ?? 1) - 1) < EPSILON &&
    currentRate !== null &&
    Math.abs(currentRate - 1) >= EPSILON
  ) {
    checks.push({ type: "exchangeRateNotSet", currencyCode, currentRate });
  }

  return checks;
}

/** The tax a memo already stores: `amount` is its gross. */
export type StoredMemoTax = {
  amount: number;
  taxAmount: number;
  taxCodeId: string | null;
};

/** Whether a memo saved with `taxCodeId` keeps the rate its stored tax implies:
 *  it carries tax and its code is unchanged (both null counts as unchanged). */
export function memoKeepsStoredTaxRate(
  stored: StoredMemoTax,
  taxCodeId: string | null
): boolean {
  return stored.taxAmount !== 0 && stored.taxCodeId === (taxCodeId || null);
}

/**
 * The one decision for a memo's stored amounts (spec "Memo tax"), shared by
 * `upsertMemo` and `MemoForm` so the form shows what a save stores. Stored tax
 * is never dropped silently:
 *
 * - A memo that keeps its tax code (both null counts as kept) and carries tax
 *   keeps its stored rate, `taxAmount / (amount − taxAmount)`, applied to the
 *   new net. That covers a codeless memo made from lines with a bare percent
 *   (tax 8 on 100, no code) and a coded memo whose source line overrode the
 *   code's percent. An unchanged net keeps the stored tax exactly.
 * - A changed code takes the new code's rate on the memo date (`codeRate`).
 * - `amount` with no `netAmount` is a gross with no tax. On a memo that
 *   carries tax it is refused: storing it would drop the tax.
 *
 * `stored` is null on create. `codeRate` is the submitted code's rate on the
 * memo date, 0 when no code is submitted.
 */
export function resolveMemoTaxAmounts(args: {
  stored: StoredMemoTax | null;
  netAmount: number | undefined;
  amount: number | undefined;
  taxCodeId: string | null;
  codeRate: number;
  decimals: number;
}):
  | { netAmount: number; taxAmount: number; amount: number }
  | { error: string } {
  const { stored, decimals } = args;
  const storedTax = stored ? stored.taxAmount : 0;
  const carriesTax =
    stored !== null && (storedTax !== 0 || stored.taxCodeId !== null);

  if (args.netAmount === undefined) {
    if (args.amount === undefined) return { error: "Net amount is required" };
    if (args.taxCodeId) return { error: "A tax code needs a net amount" };
    if (carriesTax) return { error: "This memo carries tax; send netAmount" };
    return { netAmount: args.amount, taxAmount: 0, amount: args.amount };
  }

  if (stored !== null && memoKeepsStoredTaxRate(stored, args.taxCodeId)) {
    const storedNet = round(stored.amount - storedTax, decimals);
    const netAmount = round(args.netAmount, decimals);
    const taxAmount = equals(netAmount, storedNet)
      ? round(storedTax, decimals)
      : applyRate(netAmount, deriveRate(storedTax, storedNet), decimals);
    return {
      netAmount,
      taxAmount,
      amount: round(netAmount + taxAmount, decimals)
    };
  }

  return memoAmounts(args.netAmount, args.codeRate, decimals);
}

// Aging report

// Pure report helpers, kept independent of the service graph so they can be
// unit-tested. The CSV message descriptors are translated by the route.

// AR / AP aging downloads use one row per open document or unapplied payment.

export type AgingCsvCounterparty = {
  partyId: string;
  paymentTerm?: string | null;
  current: number;
  bucket1: number;
  bucket2: number;
  bucket3: number;
  bucket4: number;
  unapplied: number;
  total: number;
};

export type AgingCsvDocument = {
  partyId: string;
  documentNumber: string;
  /** 'Invoice' | 'Credit Memo' | 'Debit Memo' */
  documentType: string;
  transactionDate: string | null;
  dateDue: string | null;
  originalInBase: number;
  openInBase: number;
  /** The supplier's own invoice number (AP only; null on memos). */
  supplierReference?: string | null;
};

export type AgingCsvInput = {
  labels: AgingCsvLabels;
  partyNameById: Map<string, string>;
  aging: AgingCsvCounterparty[];
  open: AgingCsvDocument[];
  unappliedPayments: AgingCsvDocument[];
  asOfDate: string;
  agingMethod: "dueDate" | "documentDate";
  bucketDays: [number, number, number];
  /** AP carries the supplier's invoice number; AR has no such column. */
  withSupplierReference: boolean;
};

export const agingCsvMessages = {
  customer: msg`Customer`,
  supplier: msg`Supplier`,
  document: msg`Document`,
  transactionDate: msg`Transaction Date`,
  documentType: msg`Document Type`,
  invoice: msg`Invoice`,
  creditMemo: msg`Credit Memo`,
  debitMemo: msg`Debit Memo`,
  receipt: msg`Receipt`,
  disbursement: msg`Disbursement`,
  supplierInvoiceNumber: msg`Supplier Invoice Number`,
  dueDate: msg`Due Date`,
  originalAmount: msg`Original Amount`,
  daysPastDue: msg`Days Past Due`,
  paymentTerm: msg`Payment Term`,
  current: msg`Current`,
  unapplied: msg`Unapplied`,
  total: msg`Total`
};

export function agingBucketMessages([b1, b2, b3]: [number, number, number]) {
  const bucket2Start = b1 + 1;
  const bucket3Start = b2 + 1;
  const bucket4Start = b3 + 1;
  return {
    bucket1: msg`1-${b1} Days`,
    bucket2: msg`${bucket2Start}-${b2} Days`,
    bucket3: msg`${bucket3Start}-${b3} Days`,
    bucket4: msg`${bucket4Start}+ Days`
  };
}

export type AgingCsvLabels = {
  party: string;
  document: string;
  transactionDate: string;
  documentType: string;
  invoice: string;
  creditMemo: string;
  debitMemo: string;
  receipt: string;
  disbursement: string;
  supplierInvoiceNumber: string;
  dueDate: string;
  originalAmount: string;
  daysPastDue: string;
  paymentTerm: string;
  current: string;
  bucket1: string;
  bucket2: string;
  bucket3: string;
  bucket4: string;
  unapplied: string;
  total: string;
};

/** Match the SQL aging RPC's date and bucket boundaries for each document. */
export function agingDocumentBuckets(
  document: Pick<
    AgingCsvDocument,
    "documentType" | "transactionDate" | "dateDue" | "openInBase"
  >,
  asOfDate: string,
  agingMethod: "dueDate" | "documentDate",
  [b1, b2, b3]: [number, number, number]
) {
  const ageDate =
    document.documentType === "Invoice" && agingMethod === "dueDate"
      ? document.dateDue
      : document.transactionDate;
  const days = ageDate ? parseDate(asOfDate).compare(parseDate(ageDate)) : 0;
  const amount = document.openInBase;
  return {
    current: days <= 0 ? amount : 0,
    bucket1: days > 0 && days <= b1 ? amount : 0,
    bucket2: days > b1 && days <= b2 ? amount : 0,
    bucket3: days > b2 && days <= b3 ? amount : 0,
    bucket4: days > b3 ? amount : 0
  };
}

export function agingCsvTable({
  labels,
  partyNameById,
  aging,
  open,
  unappliedPayments,
  asOfDate,
  agingMethod,
  bucketDays,
  withSupplierReference
}: AgingCsvInput): { fields: string[]; rows: unknown[][] } {
  const documentTypeLabels: Record<string, string> = {
    Invoice: labels.invoice,
    "Credit Memo": labels.creditMemo,
    "Debit Memo": labels.debitMemo,
    Receipt: labels.receipt,
    Disbursement: labels.disbursement
  };
  const fields = [
    labels.party,
    labels.document,
    labels.transactionDate,
    labels.documentType,
    ...(withSupplierReference ? [labels.supplierInvoiceNumber] : []),
    labels.dueDate,
    labels.originalAmount,
    labels.daysPastDue,
    labels.paymentTerm,
    labels.current,
    labels.bucket1,
    labels.bucket2,
    labels.bucket3,
    labels.bucket4,
    labels.unapplied,
    labels.total
  ];

  const openByParty = new Map<
    string,
    { document: AgingCsvDocument; isPayment: boolean }[]
  >();
  for (const doc of open) {
    const list = openByParty.get(doc.partyId) ?? [];
    list.push({ document: doc, isPayment: false });
    openByParty.set(doc.partyId, list);
  }
  for (const payment of unappliedPayments) {
    const list = openByParty.get(payment.partyId) ?? [];
    list.push({ document: payment, isPayment: true });
    openByParty.set(payment.partyId, list);
  }

  const agingByParty = new Map(aging.map((row) => [row.partyId, row]));
  const partyIds = new Set([
    ...aging.map((row) => row.partyId),
    ...openByParty.keys()
  ]);
  const rows = [...partyIds].flatMap((partyId) => {
    const name = partyNameById.get(partyId) ?? partyId;
    const paymentTerm = agingByParty.get(partyId)?.paymentTerm ?? "";
    return (openByParty.get(partyId) ?? []).map(
      ({ document: doc, isPayment }) => {
        const buckets = isPayment
          ? { current: 0, bucket1: 0, bucket2: 0, bucket3: 0, bucket4: 0 }
          : agingDocumentBuckets(doc, asOfDate, agingMethod, bucketDays);
        return [
          name,
          doc.documentNumber,
          doc.transactionDate ?? "",
          documentTypeLabels[doc.documentType] ?? doc.documentType,
          ...(withSupplierReference ? [doc.supplierReference ?? ""] : []),
          doc.dateDue ?? "",
          doc.originalInBase,
          daysPastDue(asOfDate, doc.dateDue) ?? "",
          paymentTerm,
          buckets.current,
          buckets.bucket1,
          buckets.bucket2,
          buckets.bucket3,
          buckets.bucket4,
          isPayment ? doc.openInBase : 0,
          doc.openInBase
        ];
      }
    );
  });

  return { fields, rows };
}

/** Due today or later is current; memos have no due date. */
export function daysPastDue(asOfDate: string, dateDue: string | null) {
  if (!dateDue) return null;
  return Math.max(0, parseDate(asOfDate).compare(parseDate(dateDue)));
}

/** The `salesInvoices` view's columns an invoice's state is read from:
 *  select them with this. */
export const SALES_INVOICE_STATE_COLUMNS =
  "status,postingDate,automationHoldReason,automateOn,agreementInvoiceAutomation,sentAt,sentTo,sendError,sendQueuedAt,sendVia" as const;

/** What an invoice's state is decided from (`SALES_INVOICE_STATE_COLUMNS`). */
export type SalesInvoiceStateFields = {
  status: string | null;
  postingDate: string | null;
  automationHoldReason: string | null;
  /** The day the daily run posts and sends a draft made early. */
  automateOn: string | null;
  /** Its rental agreement's Invoicing now: the draft posts on `automateOn`
   *  only while that posts. */
  agreementInvoiceAutomation: InvoiceAutomation | null;
  sentAt: string | null;
  sentTo: string | null;
  sendError: string | null;
  sendQueuedAt: string | null;
  sendVia: string | null;
};

export type SalesInvoiceSendState =
  | "Emailed"
  | "Sent via Stripe"
  | "Sending"
  | "Not sent"
  | "Never sent";

/**
 * How long a queued invoice send may take before it counts as failed. The
 * send jobs' two retries end well inside it. Past it the invoice reads
 * "Not sent" and offers Send again; a late job cannot send twice, as it
 * re-reads `sentAt` under the invoice's send lock.
 */
export const SALES_INVOICE_SEND_TIMEOUT_MINUTES = 15;

/** Whether a send queued at `sendQueuedAt` may still be running at `asOf`
 *  (an ISO instant): it is inside SALES_INVOICE_SEND_TIMEOUT_MINUTES. */
export function isSalesInvoiceSendInFlight(
  sendQueuedAt: string | null,
  asOf: string
): boolean {
  if (!sendQueuedAt) return false;
  const deadline = parseAbsolute(sendQueuedAt, "UTC").add({
    minutes: SALES_INVOICE_SEND_TIMEOUT_MINUTES
  });
  return deadline.compare(parseAbsolute(asOf, "UTC")) >= 0;
}

/** The earliest queue time of a send still in flight at `asOf`, as an ISO
 *  instant: a queue stamped before it timed out. */
export function salesInvoiceSendInFlightSince(asOf: string): string {
  return parseAbsolute(asOf, "UTC")
    .subtract({ minutes: SALES_INVOICE_SEND_TIMEOUT_MINUTES })
    .toAbsoluteString();
}

/**
 * How a posted invoice's send stands at `asOf` (an ISO instant); null before
 * the post and once voided.
 */
export function salesInvoiceSendState(
  invoice: SalesInvoiceStateFields,
  asOf: string
): SalesInvoiceSendState | null {
  if (invoice.status === "Voided") return null;
  // Posted, as the header reads it: the post stamps a posting date.
  if (invoice.postingDate === null) return null;
  if (invoice.sentAt) {
    return invoice.sendVia === "Stripe" ? "Sent via Stripe" : "Emailed";
  }
  // A queued send clears the last error, so an error beside a queue is older.
  // A queue nothing ended in time (the job never ran, or its failure write
  // failed) is a failed send. The salesInvoices view's needsReview counts it
  // too, with the same timeout (pinned by send-sales-invoice.test.ts).
  if (invoice.sendQueuedAt) {
    return isSalesInvoiceSendInFlight(invoice.sendQueuedAt, asOf)
      ? "Sending"
      : "Not sent";
  }
  // As the view's needsReview reads it: an empty error is still an error.
  if (invoice.sendError !== null) return "Not sent";
  return "Never sent";
}

export type SalesInvoiceState =
  | "Draft"
  | "Pending"
  | "Needs Review"
  | "Scheduled"
  | "Posted"
  | "Voided"
  | Exclude<SalesInvoiceSendState, "Never sent">;

/** The one label an invoice's state reads as at `asOf` (an ISO instant). */
export function salesInvoiceState(
  invoice: SalesInvoiceStateFields,
  asOf: string
): SalesInvoiceState {
  const sendState = salesInvoiceSendState(invoice, asOf);
  if (invoice.status === "Voided") return "Voided";
  if (sendState === "Never sent") return "Posted";
  if (sendState) return sendState;
  // A post that crashed can leave its claim Pending until automation puts it back.
  if (invoice.status === "Pending") return "Pending";
  // Not posted: a Draft may be held or scheduled; any other unposted status
  // reads as a draft. A hold a person chose keeps it a plain draft.
  if (invoice.status === "Draft") {
    if (invoice.automationHoldReason) {
      return HAND_POSTED_HOLDS.has(invoice.automationHoldReason)
        ? "Draft"
        : "Needs Review";
    }
    if (
      invoice.automateOn &&
      invoiceAutomationPosts(invoice.agreementInvoiceAutomation)
    ) {
      return "Scheduled";
    }
  }
  return "Draft";
}

/** The status an invoice's status pill shows: a scheduled draft reads
 *  Scheduled, not Draft. */
export function salesInvoiceShownStatus(
  status: string | null,
  state: SalesInvoiceState
): string | null {
  return state === "Scheduled" ? "Scheduled" : status;
}

/** The states an invoice's status badge already says: a badge beside it
 *  shows the others. */
export const STATUS_SHOWN: ReadonlySet<SalesInvoiceState> = new Set([
  "Draft",
  "Pending",
  "Posted",
  "Voided"
]);

/** A posted invoice not yet sent and not sending can be sent. */
export function canSendSalesInvoice(
  invoice: SalesInvoiceStateFields,
  asOf: string
): boolean {
  const sendState = salesInvoiceSendState(invoice, asOf);
  return sendState === "Never sent" || sendState === "Not sent";
}

/** Whether a draft's `automateOn` day has come on the company's `today` (an
 *  ISO date): the next daily run posts it. */
export function hasAutomateDayCome(
  automateOn: string | null,
  today: string
): boolean {
  return (
    automateOn !== null && parseDate(automateOn).compare(parseDate(today)) <= 0
  );
}
