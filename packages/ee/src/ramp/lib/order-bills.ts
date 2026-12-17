// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * What Carbon remembers about a Ramp bill it brought in for a purchase order,
 * kept in the bill mapping's metadata.
 *
 * The bill is Ramp's: it can change after Carbon posted an invoice for it, and
 * Ramp's own accounting sync books it at Ramp's coding. So the mapping holds
 * what the bill said (to notice a change) and how Ramp coded it (to send the
 * accounting system only the difference from Carbon's posting).
 */

import { z } from "zod";
import { ExternalBillCodingSchema } from "../../accounting/core/bill-adjustment";
import type { RampCodingSelection } from "./coding";
import type { RampBill, RampBillLineItem } from "./models";

/** The mapping of a Ramp bill to the purchase invoice made for it. */
export const RAMP_BILL_ENTITY = "bill";

/**
 * The mapping of a Ramp bill to an invoice voided because the bill changed or
 * went away. The bill's next invoice takes over the `bill` mapping; this one
 * keeps the coding the void's journal still needs. A bill can have several.
 */
export const RAMP_VOIDED_BILL_ENTITY = "voidedBill";

const ImportedRampBillSchema = ExternalBillCodingSchema.extend({
  fingerprint: z.string()
});

export type ImportedRampBill = z.infer<typeof ImportedRampBillSchema>;

/** The import a bill mapping records, or null for any other bill mapping. */
export function readImportedRampBill(
  metadata: unknown
): ImportedRampBill | null {
  const imported = (metadata as { importedBill?: unknown } | null)
    ?.importedBill;
  const parsed = ImportedRampBillSchema.safeParse(imported);
  return parsed.success ? parsed.data : null;
}

/** The mapping metadata that records an import. */
export const importedRampBillMetadata = (bill: ImportedRampBill) => ({
  importedBill: bill
});

/** Every line of a bill: the ordinary ones, then the inventory ones. */
export function rampBillLines(bill: RampBill): RampBillLineItem[] {
  return [...(bill.line_items ?? []), ...(bill.inventory_line_items ?? [])];
}

/** A bill's currency: its amount's, else the older flat field. */
export const rampBillCurrency = (
  bill: Pick<RampBill, "amount" | "currency_code">
): string | undefined =>
  (typeof bill.amount === "object" ? bill.amount.currency_code : undefined) ??
  bill.currency_code;

/** The GL account option a line is coded to, with its name in Ramp. */
export function rampLineAccount(
  selections:
    | ReadonlyArray<RampCodingSelection & { name?: string | null }>
    | null
    | undefined
): { id: string; name: string | null } | null {
  for (const selection of selections ?? []) {
    const type = selection.category_info?.type ?? selection.type;
    if (type === "GL_ACCOUNT" && selection.external_id) {
      return { id: selection.external_id, name: selection.name ?? null };
    }
  }
  return null;
}

const minorAmount = (value: RampBillLineItem["amount"]) =>
  typeof value === "object" ? value.amount : value;

/**
 * Everything about a bill that decides what Carbon posts for it. Dates, memos,
 * approvals and payment are left out: they change on a bill that is still the
 * same bill. Line order is left out too.
 *
 * Every bill mapping stores this, and a different value voids and reposts the
 * invoice: a change here must give the same value for a bill that did not
 * change.
 */
export function rampBillFingerprint(bill: RampBill): string {
  const lines = rampBillLines(bill)
    .map((line) =>
      JSON.stringify([
        line.purchase_order_line_item_id ?? null,
        minorAmount(line.amount) ?? null,
        line.quantity ?? null,
        rampLineAccount(line.accounting_field_selections)?.id ?? null
      ])
    )
    .sort();
  return JSON.stringify([
    (bill.invoice_number ?? "").trim(),
    rampBillCurrency(bill) ?? null,
    minorAmount(bill.amount) ?? null,
    rampBillPurchaseOrderIds(bill),
    bill.vendor?.id ?? null,
    lines
  ]);
}

/** The Ramp purchase orders a bill is matched to. */
export function rampBillPurchaseOrderIds(bill: RampBill): string[] {
  const one = bill.purchase_order_id;
  return [
    ...new Set([
      ...(bill.purchase_order_ids ?? []),
      ...(typeof one === "string" ? [one] : [])
    ])
  ].sort();
}

/** Approval states a bill does not come back from. */
const REFUSED_APPROVALS = new Set(["REJECTED", "TERMINATED"]);

/**
 * Where a bill stands for Carbon: `due` is owed, `gone` was archived, rejected
 * or deleted, `waiting` is in approval and may still become either.
 */
export function rampBillStanding(
  bill: RampBill | null
): "due" | "gone" | "waiting" {
  if (!bill || bill.archived_at) return "gone";
  const approval = bill.approval_status ?? "";
  if (REFUSED_APPROVALS.has(approval)) return "gone";
  return approval === "APPROVED" ? "due" : "waiting";
}
