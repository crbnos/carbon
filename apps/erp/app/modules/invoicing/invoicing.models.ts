// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants, type Database } from "@carbon/database";
import { type PageId, pageOfTable } from "@carbon/database/access";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import { SALES_INVOICE_SEND_VIAS } from "@carbon/database/invoice-automation";
import {
  purchaseInvoiceStatus,
  reimbursementStatus,
  salesInvoiceStatus
} from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { moneyFormatOptions } from "@carbon/utils/format";
import { parseDate } from "@internationalized/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
// Import the constants from the models file directly (not the `../shared` barrel),
// which also re-exports shared.service/shared.server — those transitively pull in
// `@carbon/auth`'s Lingui-macro glossary and break plain unit tests of this module.
import {
  incoterms,
  itemType,
  methodType,
  migrationDimensionTagValidator,
  migrationSupportingRefValidator
} from "~/modules/shared/shared.models";

/** The classes a purchase or purchase order G/L Account line may be coded to.
 *  Revenue is left out: a supplier's credit belongs on a credit memo, not a
 *  debit to sales. */
export const purchaseLineAccountClasses = [
  "Asset",
  "Liability",
  "Equity",
  "Expense"
] as const;

export const purchaseInvoiceLineType = [
  "Part",
  "Service",
  "Material",
  "Tool",
  "Consumable",
  // "Fixed Asset",
  "G/L Account",
  "Lease",
  "Comment"
] as const;

export const purchaseInvoiceStatusType = [
  "Draft",
  // "Return",
  "Pending",
  "Partially Paid",
  "Open",
  "Debit Note Issued",
  "Paid",
  "Voided",
  "Overdue"
] as const;

/**
 * Purchase Invoice is locked (non-editable) when status is anything other than Draft.
 * Once posted/confirmed, no edits are allowed regardless of permission level.
 * The only way to make changes is to reopen it to Draft first.
 */
export function isPurchaseInvoiceLocked(
  status: (typeof purchaseInvoiceStatusType)[number] | string | null | undefined
): boolean {
  return purchaseInvoiceStatus.is("locked", status);
}

export const salesInvoiceLineType = [
  "Part",
  "Service",
  "Material",
  "Tool",
  "Consumable",
  "Fixed Asset",
  // "G/L Account",
  "Comment"
] as const;

export const salesInvoiceStatusType = [
  "Draft",
  // "Return",
  "Pending",
  "Partially Paid",
  "Submitted",
  "Credit Note Issued",
  "Paid",
  "Voided",
  "Overdue"
] as const;

/**
 * Sales Invoice is locked (non-editable) when status is anything other than Draft.
 * Once posted/confirmed, no edits are allowed regardless of permission level.
 */
export function isSalesInvoiceLocked(
  status: string | null | undefined
): boolean {
  return salesInvoiceStatus.is("locked", status);
}

type InvoiceCurrency = { currencyCode: string; exchangeRate: number };

/**
 * The columns written when a sales invoice's invoice customer changes. It
 * never writes `customerId`, the sold-to customer. A customer with no
 * currency (`currency` null) leaves the invoice's currency as it is.
 */
export function salesInvoiceCustomerChange(
  invoiceCustomerId: string,
  currency: InvoiceCurrency | null
) {
  return {
    invoiceCustomerId,
    invoiceCustomerContactId: null,
    invoiceCustomerLocationId: null,
    ...currency
  };
}

/**
 * The columns written when a purchase invoice's invoice supplier changes. It
 * never writes `supplierId`. A supplier with no currency (`currency` null)
 * leaves the invoice's currency as it is.
 */
export function purchaseInvoiceSupplierChange(
  invoiceSupplierId: string,
  currency: InvoiceCurrency | null
) {
  return {
    invoiceSupplierId,
    invoiceSupplierContactId: null,
    invoiceSupplierLocationId: null,
    ...currency
  };
}

export const purchaseInvoiceValidator = z.object({
  id: zfd.text(z.string().optional()),
  invoiceId: zfd.text(z.string().optional()),
  supplierId: z.string().min(1, { message: "Supplier is required" }),
  supplierReference: zfd.text(z.string().optional()),
  paymentTermId: zfd.text(z.string().optional()),
  currencyCode: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  invoiceSupplierId: zfd.text(z.string().optional()),
  invoiceSupplierContactId: zfd.text(z.string().optional()),
  invoiceSupplierLocationId: zfd.text(z.string().optional()),
  dateIssued: zfd.text(z.string().optional()),
  dateDue: zfd.text(z.string().optional()),
  supplierShippingCost: zfd.numeric(z.number().optional()),
  exchangeRate: zfd.numeric(z.number().optional()),
  exchangeRateUpdatedAt: zfd.text(z.string().optional())
});

export const purchaseInvoiceDeliveryValidator = z.object({
  id: z.string(),
  locationId: zfd.text(z.string().optional()),
  shippingMethodId: zfd.text(z.string().optional()),
  shippingTermId: zfd.text(z.string().optional()),
  supplierShippingCost: zfd.numeric(z.number().optional().default(0)),
  incoterm: zfd.text(z.enum(incoterms).optional()),
  incotermLocation: zfd.text(z.string().optional()),
  customFields: z.any().optional()
});

export const purchaseInvoiceLineValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    invoiceId: z.string().min(1, { message: "Invoice is required" }),
    invoiceLineType: z.enum(
      [
        ...itemType,
        "Fixture",
        "G/L Account",
        "Fixed Asset",
        "Lease",
        "Comment"
      ],

      {
        error: "Type is required"
      }
    ),
    purchaseOrderId: zfd.text(z.string().optional()),
    purchaseOrderLineId: zfd.text(z.string().optional()),
    itemId: zfd.text(z.string().optional()),
    accountId: zfd.text(z.string().optional()),
    costCenterId: zfd.text(z.string().optional()),
    projectId: zfd.text(z.string().optional()),
    projectElementId: zfd.text(z.string().optional()),
    assetId: zfd.text(z.string().optional()),
    // A Lease line names the lease; a drafted one also its payment row.
    leaseId: zfd.text(z.string().optional()),
    leasePaymentId: zfd.text(z.string().optional()),
    description: zfd.text(z.string().optional()),
    quantity: zfd.numeric(z.number().optional()),
    purchaseUnitOfMeasureCode: zfd.text(z.string().optional()),
    inventoryUnitOfMeasureCode: zfd.text(z.string().optional()),
    conversionFactor: zfd.numeric(z.number().optional()),
    supplierUnitPrice: zfd.numeric(z.number().optional()),
    supplierShippingCost: zfd.numeric(z.number().optional().default(0)),
    supplierTaxAmount: zfd.numeric(z.number().optional().default(0)),
    taxCodeId: zfd.text(z.string().optional()),
    taxPercent: zfd.numeric(z.number().min(0).max(1).optional().default(0)),
    requiredDate: zfd.text(z.string().optional()),
    locationId: zfd.text(z.string().optional()),
    storageUnitId: zfd.text(z.string().optional()),
    exchangeRate: zfd.numeric(z.number().optional())
  })
  .refine(
    (data) =>
      ["Part", "Service", "Material", "Tool", "Consumable"].includes(
        data.invoiceLineType
      )
        ? data.itemId
        : true,
    {
      message: "Item is required",
      path: ["itemId"] // path of error
    }
  )
  .refine(
    (data) =>
      ["Part", "Material", "Tool", "Consumable"].includes(data.invoiceLineType)
        ? data.locationId
        : true,
    {
      message: "Location is required",
      path: ["locationId"]
    }
  )
  .refine(
    (data) => (data.invoiceLineType === "G/L Account" ? data.accountId : true),
    {
      message: "Account is required",
      path: ["accountId"]
    }
  )
  .refine(
    (data) =>
      data.invoiceLineType === "G/L Account" ? data.description : true,
    {
      message: "Description is required",
      path: ["description"]
    }
  )
  .refine((data) => (data.invoiceLineType === "Lease" ? data.leaseId : true), {
    message: "Lease is required",
    path: ["leaseId"]
  })
  .refine(
    (data) => (data.invoiceLineType === "Lease" ? data.description : true),
    {
      message: "Description is required",
      path: ["description"]
    }
  )
  .refine(
    (data) =>
      data.invoiceLineType === "Fixed Asset"
        ? (data.quantity ?? 1) === 1
        : true,
    {
      message: "Fixed Asset quantity must be 1",
      path: ["quantity"]
    }
  );

export const salesInvoiceValidator = z.object({
  id: zfd.text(z.string().optional()),
  invoiceId: zfd.text(z.string().optional()),
  customerId: z.string().min(1, { message: "Customer is required" }),
  customerReference: zfd.text(z.string().optional()),
  paymentTermId: zfd.text(z.string().optional()),
  currencyCode: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  invoiceCustomerId: zfd.text(z.string().optional()),
  invoiceCustomerContactId: zfd.text(z.string().optional()),
  invoiceCustomerLocationId: zfd.text(z.string().optional()),
  dateIssued: zfd.text(z.string().optional()),
  dateDue: zfd.text(z.string().optional()),
  supplierShippingCost: zfd.numeric(z.number().optional()),
  exchangeRate: zfd.numeric(z.number().optional()),
  exchangeRateUpdatedAt: zfd.text(z.string().optional())
});

export const stripeCustomerActions = [
  "use-linked",
  "link-existing",
  "create"
] as const;

/** The fields this panel emits, plus the email its parent commits — for a
 *  form outside the invoice post modal (the contract confirm modal) that
 *  submits the user's Stripe customer choice. The action re-checks it with
 *  `linkStripeCustomerForBilling`. */
export const stripeCustomerChoiceValidator = z.object({
  stripeCustomerAction: z.enum(stripeCustomerActions).optional(),
  stripeCustomerId: zfd.text(z.string().optional()),
  stripeContactEmail: zfd.text(
    z.string().email({ message: "Email is invalid" }).optional()
  )
});

export const salesInvoicePostOptionsValidator = z
  .object({
    notification: z.enum([...SALES_INVOICE_SEND_VIAS, "None"]).optional(),
    customerContact: zfd.text(z.string().optional()),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional(),
    // What the user agreed to do with the connected account's customer list.
    stripeCustomerAction: z.enum(stripeCustomerActions).optional(),
    // The customer to link to, when the user picked one Stripe already had.
    stripeCustomerId: zfd.text(z.string().optional()),
    // Supplied only when the selected contact had no email on file.
    stripeContactEmail: zfd.text(
      z.string().email({ message: "Email is invalid" }).optional()
    ),
    // Supplied only when the invoice's own dateDue wouldn't survive
    // stripeDueDate (missing, on/before today, or too far out) — see the post modal.
    stripeDueDate: zfd.text(z.string().optional())
  })
  .refine(
    (data) =>
      data.notification === "Email" || data.notification === "Stripe"
        ? data.customerContact
        : true,
    {
      message: "Customer contact is required",
      path: ["customerContact"] // path of error
    }
  )
  // The guard that makes the confirmation step structurally mandatory: with no
  // action there is no code path left that creates a customer on a merchant's
  // account, so a stale or hand-rolled form body cannot skip the dialog.
  .refine(
    (data) =>
      data.notification === "Stripe" ? data.stripeCustomerAction : true,
    {
      message: "Confirm the Stripe customer before posting",
      path: ["stripeCustomerAction"]
    }
  )
  .refine(
    (data) =>
      data.stripeCustomerAction === "link-existing"
        ? data.stripeCustomerId
        : true,
    {
      message: "Select the Stripe customer to link",
      path: ["stripeCustomerId"]
    }
  );

/** The invoice's Send: the dialog's email to a contact and who else gets a
 *  copy, or Stripe's Send, which names no one. */
export const salesInvoiceSendValidator = z
  .object({
    via: z.enum(SALES_INVOICE_SEND_VIAS),
    customerContact: zfd.text(z.string().optional()),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional()
  })
  .refine((data) => data.via === "Stripe" || data.customerContact, {
    message: "Customer contact is required",
    path: ["customerContact"]
  });

/** The screen requires a chosen date. API and MCP callers may omit it. */
export const salesInvoicePostValidator =
  salesInvoicePostOptionsValidator.safeExtend({
    postingDate: z.iso.date({ message: "Choose an invoice date" }),
    expectedDueDate: z.iso.date({ message: "Review the invoice due date" })
  });

export const salesInvoiceShipmentValidator = z.object({
  id: z.string(),
  locationId: zfd.text(z.string().optional()),
  // The customer's ship-to (a `customerLocation` of the invoice's customer).
  // Never the bill-to: sales rules evaluate standalone lines against it.
  customerLocationId: zfd.text(z.string().optional()),
  shippingMethodId: zfd.text(z.string().optional()),
  shippingTermId: zfd.text(z.string().optional()),
  shippingCost: zfd.numeric(z.number().optional().default(0)),
  incoterm: zfd.text(z.enum(incoterms).optional()),
  incotermLocation: zfd.text(z.string().optional()),
  customFields: z.any().optional()
});

/**
 * A service period is both dates or neither, with the end on or after the
 * start. `zfd.text` has already turned an empty submission into undefined.
 * A malformed date fails the check instead of throwing out of the refine.
 */
function isValidServicePeriod(data: {
  serviceStartDate?: string;
  serviceEndDate?: string;
}): boolean {
  const { serviceStartDate, serviceEndDate } = data;
  if (!serviceStartDate && !serviceEndDate) return true;
  if (!serviceStartDate || !serviceEndDate) return false;
  try {
    return parseDate(serviceEndDate).compare(parseDate(serviceStartDate)) >= 0;
  } catch {
    return false;
  }
}

/**
 * A sales invoice line that bills a service with no item: a service job's
 * labor or fixed price line, written by `createServiceInvoice`. Its
 * description names it, and it has no method, location or stock. "Labor" is
 * the type those lines had before 2026-11-01; old rows still carry it and
 * read the same way.
 */
export function isItemlessServiceLine(line: {
  invoiceLineType?: string | null;
  itemId?: string | null;
}): boolean {
  return (
    (line.invoiceLineType === "Service" || line.invoiceLineType === "Labor") &&
    !line.itemId
  );
}

/**
 * An edit of a Service line with no item. Only an existing line may have no
 * item: `updateSalesInvoiceLine` refuses one that had an item.
 */
function isEditedItemlessServiceLine(data: {
  id?: string;
  invoiceLineType: string;
  itemId?: string;
}): boolean {
  return !!data.id && isItemlessServiceLine(data);
}

export const salesInvoiceLineValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    invoiceId: z.string().min(1, { message: "Invoice is required" }),
    // "Rental" lines are written by rental invoice generation, never offered as
    // a choice (it is not in `salesInvoiceLineType`); it is accepted here so a
    // rental line's shape validates. The DB requires a rental agreement line on
    // every Rental row, so a hand-posted one is still refused.
    invoiceLineType: z.enum([...itemType, "Fixture", "Fixed Asset", "Rental"], {
      error: "Type is required"
    }),
    // Wrapped in zfd.text so an empty-string submission (the form always posts a
    // hidden methodType) coerces to undefined instead of failing the enum check.
    // Requiredness is enforced conditionally by the refine below, which exempts
    // Fixed Asset and Rental lines and a Service line with no item.
    methodType: zfd.text(
      z
        .enum(methodType, {
          error: "Method is required"
        })
        .optional()
    ),
    purchaseOrderId: zfd.text(z.string().optional()),
    purchaseOrderLineId: zfd.text(z.string().optional()),
    itemId: zfd.text(z.string().optional()),
    accountId: zfd.text(z.string().optional()),
    assetId: zfd.text(z.string().optional()),
    addOnCost: zfd.numeric(z.number().optional().default(0)),
    nonTaxableAddOnCost: zfd.numeric(z.number().optional().default(0)),
    description: zfd.text(z.string().optional()),
    quantity: zfd.numeric(z.number().optional()),
    unitOfMeasureCode: zfd.text(z.string().default("EA")),
    unitPrice: zfd.numeric(z.number().optional()),
    // Percent points (0–100), as the form types it; the route stores the 0–1
    // fraction the column holds. It discounts the merchandise only.
    discountPercent: zfd.numeric(z.number().min(0).max(100).optional()),
    shippingCost: zfd.numeric(z.number().optional().default(0)),
    taxPercent: zfd.numeric(z.number().optional().default(0)),
    taxCodeId: zfd.text(z.string().optional()),
    locationId: zfd.text(z.string().optional()),
    storageUnitId: zfd.text(z.string().optional()),
    exchangeRate: zfd.numeric(z.number().optional()),
    serviceStartDate: zfd.text(z.string().optional()),
    serviceEndDate: zfd.text(z.string().optional())
  })
  .refine(
    (data) =>
      ["Part", "Service", "Material", "Tool", "Consumable"].includes(
        data.invoiceLineType
      )
        ? !!data.itemId || isEditedItemlessServiceLine(data)
        : true,
    {
      message: "Item is required",
      path: ["itemId"]
    }
  )
  .refine(
    (data) =>
      ["Part", "Material", "Tool", "Consumable"].includes(data.invoiceLineType)
        ? data.locationId
        : true,
    {
      message: "Location is required",
      path: ["locationId"]
    }
  )
  .refine(
    (data) => {
      if (
        data.invoiceLineType === "Fixed Asset" ||
        data.invoiceLineType === "Rental" ||
        isEditedItemlessServiceLine(data)
      )
        return true;
      return !!data.methodType;
    },
    {
      message: "Method is required",
      path: ["methodType"]
    }
  )
  .refine(
    (data) =>
      data.invoiceLineType === "Fixed Asset"
        ? (data.quantity ?? 1) === 1
        : true,
    {
      message: "Fixed Asset quantity must be 1",
      path: ["quantity"]
    }
  )
  .refine((data) => isValidServicePeriod(data), {
    message: "Service end must be on or after service start",
    path: ["serviceEndDate"]
  })
  // Rental lines carry their billing period in these columns, written by
  // rental invoice generation; every other non-Service type is a physical good.
  .refine(
    (data) =>
      data.invoiceLineType === "Service" ||
      data.invoiceLineType === "Rental" ||
      (!data.serviceStartDate && !data.serviceEndDate),
    {
      message: "Service dates only apply to Service lines",
      path: ["serviceStartDate"]
    }
  );

// ----------------------------------------------------------------------
// Credit / Debit Memos — payment-shaped documents (the `memo` table). A memo is
// a party + amount + reason GL account, applied to invoices via
// invoiceSettlement exactly like a payment, but the offset is a GL account
// (returns/allowance/adjustment) instead of cash. NOT an invoice row.
//
// The four combos = party (customer/supplier) × direction (Credit/Debit):
//   Customer Credit -> AR down,  Customer Debit -> AR up
//   Supplier Debit  -> AP down,  Supplier Credit -> AP up
// ----------------------------------------------------------------------

export const memoDirection = ["Credit", "Debit"] as const;
export const memoStatus = ["Draft", "Posted", "Voided"] as const;

export type MemoDirection = (typeof memoDirection)[number];
export type MemoStatusType = (typeof memoStatus)[number];

export function isMemoLocked(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && status !== "Draft";
}

export const memoValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    memoId: zfd.text(z.string().optional()),
    direction: z.enum(memoDirection, {
      error: "Direction is required"
    }),
    customerId: zfd.text(z.string().optional()),
    supplierId: zfd.text(z.string().optional()),
    memoDate: z.string().min(1, { message: "Date is required" }),
    currencyCode: z.string().min(1, { message: "Currency is required" }),
    exchangeRate: zfd.numeric(z.number().positive().default(1)),
    // The memo form enters the NET and a tax code; `upsertMemo` computes the
    // tax forward from the code's rate on the memo date and stores
    // amount = net + tax. A caller that sends `amount` and
    // no `netAmount` keeps the old meaning: a gross with no tax — refused on
    // an update of a memo that carries tax (`resolveMemoTaxAmounts` in invoicing.utils).
    netAmount: zfd.numeric(
      z.number().positive({ message: "Net amount must be > 0" }).optional()
    ),
    taxCodeId: zfd.text(z.string().optional()),
    amount: zfd.numeric(
      z.number().positive({ message: "Amount must be > 0" }).optional()
    ),
    reference: zfd.text(z.string().optional()),
    notes: zfd.text(z.string().optional())
  })
  .refine((d) => Boolean(d.customerId) !== Boolean(d.supplierId), {
    message: "A memo is for exactly one party (customer or supplier)",
    path: ["customerId"]
  })
  .refine((d) => d.netAmount !== undefined || d.amount !== undefined, {
    message: "Net amount is required",
    path: ["netAmount"]
  })
  // A tax code is applied to a net. Taken with only a gross, the tax would
  // have to be worked out backwards from it, which posting never does.
  .refine((d) => !d.taxCodeId || d.netAmount !== undefined, {
    message: "A tax code needs a net amount",
    path: ["taxCodeId"]
  });

// ----------------------------------------------------------------------
// Payments (AR receipts + AP disbursements + applications)
// ----------------------------------------------------------------------

export const paymentType = ["Receipt", "Disbursement"] as const;
export const paymentMethods = Constants.public.Enums.paymentMethod;
export const paymentStatus = ["Draft", "Posted", "Voided"] as const;

export type PaymentType = (typeof paymentType)[number];
export type PaymentStatusType = (typeof paymentStatus)[number];

export function isPaymentLocked(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && status !== "Draft";
}

/** The account type a supplier payment may be paid from besides an Asset. */
export const CARD_ACCOUNT_TYPE =
  "Credit Card" satisfies Database["public"]["Enums"]["accountType"];

// A cleared API link has the same meaning as an empty form field.
const paymentDocumentId = zfd.text(z.string().optional());
const clearablePaymentDocumentId = paymentDocumentId
  .nullable()
  .transform((id) => id ?? undefined)
  .optional();

export const paymentUpdateValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    paymentId: zfd.text(z.string().optional()),
    paymentType: z.enum(paymentType, {
      error: "Payment type is required"
    }),
    customerId: zfd.text(z.string().optional()),
    supplierId: zfd.text(z.string().optional()),
    // An employee payee settles reimbursements only — it is never a trade
    // party, which is the point of the segregated employee-payable control
    // account. Mirrors the DB's widened `payment_party_check`.
    employeeId: zfd.text(z.string().optional()),
    paymentDate: z.string().min(1, { message: "Payment date is required" }),
    currencyCode: z.string().min(1, { message: "Currency is required" }),
    exchangeRate: zfd.numeric(
      z
        .number()
        .positive()
        .describe("The exchange rate of the payment currency.")
        .optional()
    ),
    // Cash may be 0: a receipt/payment can be a pure credit-application (apply
    // the party's posted credits to invoices with no cash changing hands).
    totalAmount: zfd.numeric(
      z.number().nonnegative({ message: "Total amount cannot be negative" })
    ),
    bankAccount: z.string().min(1, { message: "Bank account is required" }),
    paymentMethod: zfd.text(z.enum(paymentMethods).nullish()),
    checkNumber: zfd.text(z.string().trim().nullish()),
    reference: zfd.text(z.string().optional()),
    memo: zfd.text(z.string().optional()),
    // A customer deposit names the document it is held against — at most one
    // (`payment_deposit_document_check`). post-payment books the unapplied cash
    // of a payment carrying either reference on the prepayment account.
    salesOrderId: zfd.text(z.string().optional()),
    rentalAgreementId: zfd.text(z.string().optional()),
    // A contract deposit: how a progress or performance-based payment is
    // received (contract financing).
    customerContractId: clearablePaymentDocumentId,
    // A supplier prepayment names the purchase order it is held against;
    // post-payment books its unapplied cash on the supplier prepayment
    // account (an asset) instead of inside payables.
    purchaseOrderId: clearablePaymentDocumentId
  })
  .refine((d) => !d.checkNumber || d.paymentMethod === "Check", {
    message: "A check number requires the Check payment method",
    path: ["checkNumber"]
  })
  .refine(
    (d) =>
      [d.customerId, d.supplierId, d.employeeId].filter(Boolean).length === 1,
    {
      message:
        "A payment requires exactly one party (customer, supplier, or employee)",
      path: ["customerId"]
    }
  )
  .refine(
    (d) =>
      [
        d.salesOrderId,
        d.rentalAgreementId,
        d.customerContractId,
        d.purchaseOrderId
      ].filter(Boolean).length <= 1,
    {
      message:
        "A deposit is held against one sales order, rental agreement, contract or purchase order",
      path: ["rentalAgreementId"]
    }
  )
  .refine(
    (d) =>
      Boolean(d.customerId) ||
      !(d.salesOrderId || d.rentalAgreementId || d.customerContractId),
    {
      message: "Only a customer payment can be a deposit",
      path: ["rentalAgreementId"]
    }
  )
  .refine((d) => Boolean(d.supplierId) || !d.purchaseOrderId, {
    message: "Only a supplier payment can be a prepayment",
    path: ["purchaseOrderId"]
  });

/** Default the rate to one only on creation. An edit may omit it. */
export const paymentValidator = paymentUpdateValidator.safeExtend({
  customerContractId: paymentDocumentId,
  purchaseOrderId: paymentDocumentId,
  exchangeRate: zfd.numeric(z.number().positive().default(1))
});

/**
 * A document a payment can be a deposit for or a refund of, as the payment
 * form's "Deposit for" / "Prepayment for" picker lists them: a sales order,
 * rental agreement or contract of a customer, or a purchase order of a
 * supplier. Loaded company-wide with the party on each row — the form narrows
 * to the selected party, which can change before the payment is saved. `open`
 * is whether a NEW deposit may be taken against it (an open order / a Draft or
 * Active agreement); a refund can name any document that already holds a
 * deposit, closed or not.
 */
export type DepositDocument = {
  id: string;
  readableId: string;
  /** The customer, or for a purchase order the supplier. */
  partyId: string;
  kind: "salesOrder" | "rentalAgreement" | "customerContract" | "purchaseOrder";
  status: string;
  open: boolean;
  refundableCurrencyCodes?: string[];
};

// ----------------------------------------------------------------------
// Charges (Ramp spend-management sync)
// ----------------------------------------------------------------------

export const chargeType = [
  "Charge",
  "Credit",
  "Payment",
  "Cashback",
  "Repayment"
] as const;
export const chargeStatus = ["Draft", "Posted", "Voided"] as const;

export type ChargeType = (typeof chargeType)[number];
export type ChargeStatusType = (typeof chargeStatus)[number];

// ----------------------------------------------------------------------
// Reimbursements (employee expense payables — imported from a spend tool,
// then editable in Carbon while Draft; never hand-created)
// ----------------------------------------------------------------------

export const reimbursementStatuses = ["Draft", "Posted", "Voided"] as const;
export type ReimbursementStatusType = (typeof reimbursementStatuses)[number];

export function isReimbursementLocked(
  status: string | null | undefined
): boolean {
  return reimbursementStatus.is("locked", status);
}

/** Header edit. No create counterpart by design. */
export const reimbursementUpdateValidator = z.object({
  id: z.string().min(1),
  reimbursementDate: z
    .string()
    .min(1, { message: "Reimbursement date is required" }),
  currencyCode: z.string().min(1, { message: "Currency is required" }),
  exchangeRate: zfd.numeric(z.number().positive().default(1)),
  amount: zfd.numeric(
    z.number().finite().positive({ message: "Amount must be positive" })
  ),
  reference: zfd.text(z.string().optional()),
  notes: zfd.text(z.string().optional())
});

/**
 * One coding line. The five stored columns mirror chargeLine, plus the
 * generic dimension pairs DimensionSelector works in. Do NOT add a field per
 * dimension concept — that is what `dimensions` is.
 *
 * These lines arrive as parsed JSON from a hidden field, not as form data,
 * so this validator is plain zod (no zfd coercion) — zfd.numeric expects a
 * FormData string and would reject an already-numeric amount.
 */
export const reimbursementLineDimensionValidator = z.object({
  dimensionId: z.string().min(1),
  valueId: z.string().min(1)
});

export const reimbursementLineValidator = z
  .object({
    id: z.string().optional(),
    accountId: z.string().min(1, { message: "Account is required" }),
    costCenterId: z.string().nullish(),
    projectId: z.string().nullish(),
    projectElementId: z.string().nullish(),
    description: z.string().nullish(),
    amount: z
      .number()
      .finite()
      .positive({ message: "Line amount must be positive" }),
    dimensions: z.array(reimbursementLineDimensionValidator).default([])
  })
  .refine((line) => !line.projectElementId || !!line.projectId, {
    message: "An element needs its project",
    path: ["projectElementId"]
  });

/**
 * The editor submits the whole line set as ONE hidden JSON field, so the
 * route parses that string and runs it through this array.
 */
export const reimbursementLinesValidator = z
  .array(reimbursementLineValidator)
  .min(1, { message: "A reimbursement needs at least one line" });

/**
 * The "Pay expense" modal. Exactly three fields, and deliberately no more: they
 * are a 1:1 match for Rillet's `POST /reimbursements/{id}/payments`
 * (`{amount, date, account_code}`), which is what lets the payout sync across
 * with no impedance. The amount is in the reimbursement's DOCUMENT currency and
 * may be LESS than the balance — a partial payout is supported — so it is not
 * pinned to the balance here; the balance ceiling is enforced server-side by
 * `replaceInvoiceSettlements`.
 */
export const reimbursementPaymentValidator = z.object({
  amount: zfd.numeric(
    z.number().positive({ message: "Amount must be greater than zero" })
  ),
  paymentDate: z.string().min(1, { message: "Payment date is required" }),
  bankAccount: z.string().min(1, { message: "Bank account is required" })
});

/**
 * The raw object schema (no refinements). Routes that need to `.omit()` a source
 * key before injecting it from the URL use THIS — peeling `.refine()` layers off
 * the refined validator below with `.innerType()` is brittle (it breaks whenever
 * a refinement is added/removed).
 */
export const invoiceSettlementBase = z.object({
  id: zfd.text(z.string().optional()),
  // Source: exactly one of a payment or a memo settles the target.
  paymentId: zfd.text(z.string().optional()),
  memoId: zfd.text(z.string().optional()),
  // Target: exactly one of a sales invoice, purchase invoice, memo, or
  // reimbursement.
  targetSalesInvoiceId: zfd.text(z.string().optional()),
  targetPurchaseInvoiceId: zfd.text(z.string().optional()),
  targetMemoId: zfd.text(z.string().optional()),
  targetReimbursementId: zfd.text(z.string().optional()),
  sourceAmount: zfd.numeric(z.number().finite().nonnegative().optional()),
  appliedAmount: zfd.numeric(z.number().finite().nonnegative().default(0)),
  discountAmount: zfd.numeric(z.number().nonnegative().default(0)),
  writeOffAmount: zfd.numeric(z.number().nonnegative().default(0)),
  targetExchangeRate: zfd.numeric(
    z.number().positive({ message: "Target exchange rate must be > 0" })
  ),
  sourceExchangeRate: zfd.numeric(
    z.number().positive({ message: "Source exchange rate must be > 0" })
  ),
  appliedDate: z.string().min(1, { message: "Applied date is required" })
});

export const invoiceSettlementValidator = invoiceSettlementBase
  .refine((d) => Boolean(d.paymentId) !== Boolean(d.memoId), {
    message: "A settlement must have exactly one source (payment or memo)",
    path: ["paymentId"]
  })
  .refine(
    (d) =>
      [
        d.targetSalesInvoiceId,
        d.targetPurchaseInvoiceId,
        d.targetMemoId,
        d.targetReimbursementId
      ].filter(Boolean).length === 1,
    {
      message:
        "Application must target exactly one document (sales invoice, purchase invoice, memo, or reimbursement)",
      path: ["targetSalesInvoiceId"]
    }
  )
  .refine(
    (d) =>
      Number(d.appliedAmount) +
        Number(d.discountAmount) +
        Number(d.writeOffAmount) +
        Number(d.sourceAmount ?? 0) >
      0,
    {
      message: "At least one of applied / discount / write-off must be > 0",
      path: ["appliedAmount"]
    }
  );

/**
 * The balance views preserve any remaining document minor unit, even when its
 * base equivalent is smaller than a base currency cent.
 */
export function isInvoicePayable(
  status: string | null | undefined,
  balance: number | null | undefined
): boolean {
  return (
    !["Voided", "Draft", "Pending", "Paid"].includes(status ?? "") &&
    Number.isFinite(Number(balance)) &&
    Number(balance ?? 0) > 0
  );
}

/** Who a memo is with: a supplier (a Supplier Credit) or a customer (a Credit Memo). */
export type MemoParty = "supplier" | "customer";

/**
 * The page that owns a memo, by its party (the registry's `where` on `memo`):
 * Supplier Credits with a supplier, Credit Memos with a customer.
 */
export function memoPage(
  memo: { supplierId?: string | null; customerId?: string | null } | MemoParty
): PageId {
  const row = typeof memo === "string" ? { [`${memo}Id`]: memo } : memo;
  return pageOfTable("memo", row);
}

/**
 * The lines that take a payment's journal from `before` to `after`: per
 * account, description, target and role, what changed. Pure.
 */
export function paymentJournalDifference<
  T extends {
    accountId: string;
    description: string;
    amount: number;
    documentLineReference?: string | null;
    journalLineReference?: string | null;
    accountDefaultRole?: string | null;
  }
>(before: T[], after: T[]): T[] {
  const key = (line: T) =>
    [
      line.accountId,
      line.description,
      line.documentLineReference ?? "",
      // journalLineReference is new on every build: not part of the key.
      line.accountDefaultRole ?? ""
    ].join("|");
  const net = new Map<string, { line: T; amount: number }>();
  for (const [lines, sign] of [
    [after, 1],
    [before, -1]
  ] as const) {
    for (const line of lines) {
      const entry = net.get(key(line)) ?? { line, amount: 0 };
      entry.amount = toBaseAmount(entry.amount + sign * Number(line.amount), 1);
      net.set(key(line), entry);
    }
  }
  return [...net.values()]
    .filter((entry) => entry.amount !== 0)
    .map((entry) => ({ ...entry.line, amount: entry.amount }));
}

export const invoiceLineAccountValidator = z.object({
  accountId: z.string().min(1, { message: "Account is required" })
});

export const purchaseInvoiceRoundingValidator = z.object({
  targetTotal: zfd.numeric(z.number({ error: "Amount to match is required" }))
});

/** Linking a posted purchase invoice to the Ramp bill it is. */
export const purchaseInvoiceRampBillValidator = z.object({
  rampBill: z
    .string()
    .trim()
    .min(1, { message: "Ramp bill link or ID is required" })
});

/** Voiding a payment: the day its reversal posts on, today when left out. */
export const paymentVoidValidator = z.object({
  postingDate: z.union([z.iso.date(), z.literal("")]).optional()
});

/** Moving a posted purchase invoice to another posting date. */
export const purchaseInvoicePostingDateValidator = z.object({
  postingDate: z.iso.date({ message: "Posting date is required" })
});

/** Posting a purchase invoice: the day it posts on, and whether its receipt
 *  waits for serial or batch numbers. */
export const purchaseInvoicePostValidator = z.object({
  postingDate: z.iso.date({ message: "Choose a posting date" }),
  skipReceiptPost: zfd.checkbox({ trueValue: "true" })
});

/** Posting a pre-cutover purchase invoice to the GL: the journal's date and,
 *  when part of it is already in the opening balance, the offset account. */
export const purchaseInvoicePostToLedgerValidator = z.object({
  postingDate: z.string().min(1, { message: "Posting date is required" }),
  openingOffsetAccountId: zfd.text(z.string().optional())
});

/** A rounding adjustment never exceeds 100 minor units (1.00 USD, 100 JPY). */
export const MAX_ROUNDING_MINOR_UNITS = 100;

/** The rounding line amount that brings an invoice whose other lines total
 *  `totalWithoutRounding` to `targetTotal`, or a refusal when the gap is too
 *  large to be rounding. Amounts are in the invoice's currency. */
export function purchaseInvoiceRoundingAmount(
  totalWithoutRounding: number,
  targetTotal: number,
  decimals: number
): { amount: number } | { refusal: string } {
  // Against the total as the invoice shows it (rounded half away from zero,
  // like the view), or a half-unit remainder tips the new total one unit over.
  const amount = round(
    targetTotal - round(totalWithoutRounding, decimals),
    decimals
  );
  const max = round(MAX_ROUNDING_MINOR_UNITS / 10 ** decimals, decimals);
  if (Math.abs(amount) > max) {
    const format = new Intl.NumberFormat("en-US", moneyFormatOptions(decimals))
      .format;
    return {
      refusal: `The difference of ${format(amount)} is more than ${format(max)}, too large for a rounding adjustment. Correct the invoice lines instead.`
    };
  }
  return { amount };
}

// --- Payment requests ---------------------------------------------------------

export {
  canTransitionPaymentRequest,
  EDITABLE_PAYMENT_REQUEST_STATUSES,
  OPEN_PAYMENT_REQUEST_STATUSES,
  type PaymentRequestStatus,
  paymentRequestStatusTypes,
  paymentRequestTransitions
} from "@carbon/database/payment-request-lifecycle";

const optionalIsoDate = zfd.text(
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Enter a date" })
    .optional()
);

/** Marks a request Paid by a Posted payment the person entered by hand. */
export const paymentRequestPaidValidator = z.object({
  id: zfd.text(z.string()),
  paymentId: zfd.text(z.string({ message: "Choose a payment" }))
});

export const paymentRequestValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    purchaseInvoiceId: zfd.text(z.string().optional()),
    purchaseOrderId: zfd.text(z.string().optional()),
    amount: zfd.numeric(
      z.number().positive({ message: "Enter an amount above 0" }).optional()
    ),
    dueDate: optionalIsoDate,
    description: zfd.text(z.string().max(500).optional()),
    status: z.enum(["Planned", "Ready"]).default("Planned"),
    idempotencyKey: zfd.text(z.string().max(100).optional())
  })
  .refine((d) => Boolean(d.purchaseInvoiceId) !== Boolean(d.purchaseOrderId), {
    message: "A request belongs to one invoice or one purchase order"
  })
  .refine((d) => d.status === "Planned" || (d.amount && d.dueDate), {
    message: "A Ready request needs an amount and a due date",
    path: ["status"]
  });

// ─── Pre-cutover bulk open AR/AP migration loaders ─────────────────────────

export const MIGRATION_SUBLEDGER_MAX_ROWS = 200;

function isMigrationCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

const migrationCalendarDateField = z
  .string()
  .trim()
  .refine(isMigrationCalendarDate, "Expected an ISO YYYY-MM-DD calendar date");

export const openReceivableDocumentTypes = [
  "Invoice",
  "Credit Memo",
  "Debit Memo",
  "Unapplied Payment",
  "Customer Deposit"
] as const;

export type OpenReceivableDocumentType =
  (typeof openReceivableDocumentTypes)[number];

export const openPayableDocumentTypes = [
  "Invoice",
  "Credit Memo",
  "Debit Memo",
  "Unapplied Payment",
  "Supplier Prepayment"
] as const;

export type OpenPayableDocumentType = (typeof openPayableDocumentTypes)[number];

export const migrationPartialSettlementValidator = z.object({
  externalId: z.string().trim().min(1).max(256).optional(),
  settlementDate: migrationCalendarDateField.describe(
    "Pre-cutover settlement date (YYYY-MM-DD), on or after the invoice posting date and before the cutover date."
  ),
  amount: z
    .number()
    .positive()
    .finite()
    .describe("Settled cash principal in the document currency."),
  paymentReference: z.string().trim().max(256).optional(),
  paymentMethod: z.enum(Constants.public.Enums.paymentMethod).optional(),
  bankAccountId: z.string().trim().min(1).optional(),
  discountAmount: z
    .number()
    .min(0)
    .finite()
    .optional()
    .describe("Optional early-payment discount in company base currency."),
  writeOffAmount: z
    .number()
    .min(0)
    .finite()
    .optional()
    .describe("Optional write-off in company base currency.")
});

export type MigrationPartialSettlementInput = z.infer<
  typeof migrationPartialSettlementValidator
>;

const migrationSubledgerRowBaseShape = {
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe("Immutable source document identifier preserved verbatim."),
  sourceObjectType: z.string().trim().min(1).max(128).optional(),
  parentExternalId: z.string().trim().min(1).max(256).optional(),
  sourceRevision: z.string().trim().min(1).max(128).optional(),
  payloadDigest: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, "payloadDigest must be a 64-character SHA-256 hex")
    .optional(),
  allowDuplicateExternalId: z.boolean().optional(),
  crosswalkKey: z.string().trim().min(1).max(128).optional(),
  documentNumber: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Optional source document number (invoiceId, memoId, or paymentId); auto-sequenced when omitted."
    ),
  originalDate: migrationCalendarDateField.optional(),
  postingDate: migrationCalendarDateField.describe(
    "Historical pre-cutover posting date (YYYY-MM-DD)."
  ),
  issueDate: migrationCalendarDateField.optional(),
  dueDate: migrationCalendarDateField.optional(),
  period: z.string().trim().min(1).max(32).optional(),
  currencyCode: z
    .string()
    .trim()
    .length(3)
    .toUpperCase()
    .optional()
    .describe("3-letter ISO currency code; defaults to company base currency."),
  exchangeRate: z
    .number()
    .positive()
    .finite()
    .optional()
    .describe("Foreign-per-base exchange rate; must be 1 for base currency."),
  originalAmount: z
    .number()
    .positive()
    .finite()
    .describe("Original document gross amount in the document currency."),
  description: z.string().trim().max(500).optional(),
  reference: z.string().trim().max(256).optional(),
  paymentTermId: z.string().trim().min(1).optional(),
  paymentTermExternalId: z.string().trim().min(1).optional(),
  locationId: z.string().trim().min(1).optional(),
  locationExternalId: z.string().trim().min(1).optional(),
  offsetAccountId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Optional offset GL account for the pre-cutover Provisional journal."
    ),
  bankAccountId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Optional bank/cash GL account for payments, deposits, and partial settlements; defaults to accountDefault.bankCashAccount."
    ),
  paymentMethod: z.enum(Constants.public.Enums.paymentMethod).optional(),
  checkNumber: z.string().trim().max(128).optional(),
  dimensions: z.array(migrationDimensionTagValidator).max(32).optional(),
  supportingReferences: z
    .array(migrationSupportingRefValidator)
    .max(32)
    .optional(),
  partialSettlements: z
    .array(migrationPartialSettlementValidator)
    .max(50)
    .optional()
    .describe(
      "Optional pre-cutover partial settlements applied against an open Invoice row."
    )
};

export const openReceivableRowValidator = z.object({
  ...migrationSubledgerRowBaseShape,
  documentType: z.enum(openReceivableDocumentTypes),
  customerId: z.string().trim().min(1).optional(),
  customerExternalId: z.string().trim().min(1).optional(),
  salesOrderId: z.string().trim().min(1).optional()
});

export type OpenReceivableRowInput = z.infer<typeof openReceivableRowValidator>;

export const openPayableRowValidator = z.object({
  ...migrationSubledgerRowBaseShape,
  documentType: z.enum(openPayableDocumentTypes),
  supplierId: z.string().trim().min(1).optional(),
  supplierExternalId: z.string().trim().min(1).optional(),
  purchaseOrderId: z.string().trim().min(1).optional()
});

export type OpenPayableRowInput = z.infer<typeof openPayableRowValidator>;

const migrationSubledgerEnvelopeShape = {
  sourceSystem: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "sourceSystem may contain only letters, digits, '.', '_' and '-'"
    ),
  sourceCompanyId: z.string().trim().min(1).max(128),
  snapshotId: z.string().trim().min(1).max(128),
  batchId: z.string().trim().min(1).max(128).optional(),
  sourceRevision: z.string().trim().min(1).max(128).optional(),
  extractedAt: z.string().trim().min(1).max(64).optional(),
  cutoverDate: migrationCalendarDateField
    .optional()
    .describe(
      "Optional planned cutover date (YYYY-MM-DD); every row postingDate and settlementDate must be strictly before it."
    ),
  dryRun: z
    .boolean()
    .describe(
      "True for a side-effect-free preview returning dispositions and confirmationToken; false to commit atomically."
    ),
  confirmationToken: z.string().trim().min(1).max(512).optional()
};

export const importOpenReceivablesValidator = z.object({
  ...migrationSubledgerEnvelopeShape,
  rows: z
    .array(openReceivableRowValidator)
    .describe("1 to 200 open AR documents per batch (max 1 MiB payload).")
});

export type ImportOpenReceivablesInput = z.infer<
  typeof importOpenReceivablesValidator
>;

export const importOpenPayablesValidator = z.object({
  ...migrationSubledgerEnvelopeShape,
  rows: z
    .array(openPayableRowValidator)
    .describe("1 to 200 open AP documents per batch (max 1 MiB payload).")
});

export type ImportOpenPayablesInput = z.infer<
  typeof importOpenPayablesValidator
>;
