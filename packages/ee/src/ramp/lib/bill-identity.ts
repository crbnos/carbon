// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

type InvoiceIdentity = {
  supplierReference: string | null;
  /** Carbon's own invoice number, e.g. `APV-000232`. */
  invoiceNumber: string;
};

const supplierReferenceOf = (invoice: InvoiceIdentity) =>
  (invoice.supplierReference ?? "").trim();

/**
 * The `invoice_number` Carbon gives a bill it pushes to Ramp: the supplier's
 * reference, or Carbon's own invoice number when the invoice has none (Ramp
 * requires one).
 */
export function rampBillInvoiceNumber(invoice: InvoiceIdentity): string {
  return supplierReferenceOf(invoice) || invoice.invoiceNumber;
}

/**
 * Whether a Ramp bill's `invoice_number` names this invoice. A bill that began
 * in Ramp carries its number as the invoice's supplier reference, empty
 * included; a bill Carbon pushed without one carries Carbon's invoice number.
 */
export function rampBillMatchesInvoice(
  invoice: InvoiceIdentity,
  rampInvoiceNumber: string
): boolean {
  const number = rampInvoiceNumber.trim();
  return (
    number === supplierReferenceOf(invoice) ||
    number === rampBillInvoiceNumber(invoice)
  );
}

/** The stored and derived statuses of a posted purchase invoice. */
export const POSTED_BILL_STATUSES = [
  "Open",
  "Paid",
  "Partially Paid",
  "Overdue"
] as const;

/** Whether a Ramp bill's invoice is posted: the sync then only confirms it. */
export const isPostedRampBill = (status: string) =>
  POSTED_BILL_STATUSES.some((posted) => posted === status);
