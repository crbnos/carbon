// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { buildBillMemo } from "./bill";

/**
 * The memo is the only place a pushed bill NAMES the Carbon invoice and the
 * orders it settles, for a human reading it in Ramp. `invoice_number` belongs to
 * the SUPPLIER's reference (an AP clerk matches it against the paper).
 *
 * The bug: a bill in Ramp read only `CEX-Q-4471`, with nothing tying it to
 * `AP000008` or to the order it billed.
 *
 * Not a substitute for Ramp's own bill↔order link, which IS writable
 * (`purchase_order_ids`, plus the per-line `purchase_order_line_item_id`) and is
 * a follow-up — see `buildBillMemo`'s doc comment.
 */
describe("buildBillMemo", () => {
  it("names the Carbon invoice", () => {
    expect(buildBillMemo({ readableId: "AP000008" })).toBe("AP000008");
  });

  it("names the order the invoice bills", () => {
    expect(
      buildBillMemo({
        readableId: "AP000008",
        purchaseOrderReadableIds: ["PO000018"]
      })
    ).toBe("AP000008 · PO000018");
  });

  it("names every order on a consolidated invoice", () => {
    // One invoice against several orders is ordinary — the link lives on the
    // LINE, so naming only the first would misreport what the bill settles.
    expect(
      buildBillMemo({
        readableId: "AP000008",
        purchaseOrderReadableIds: ["PO000018", "PO000019"]
      })
    ).toBe("AP000008 · PO000018, PO000019");
  });

  it("stays a bare id when the invoice bills no order", () => {
    // A standalone payable (no PO) is common. A trailing separator there would
    // read as a missing value rather than an absent one.
    expect(
      buildBillMemo({ readableId: "AP000008", purchaseOrderReadableIds: [] })
    ).toBe("AP000008");
  });
});
