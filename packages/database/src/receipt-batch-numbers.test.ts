// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  planReceiptBatchNumbers,
  receiptBatchNumberBase
} from "./receipt-batch-numbers";

describe("receiptBatchNumberBase", () => {
  it("joins the purchase order and the day", () => {
    expect(receiptBatchNumberBase("PO000123", "2026-03-07")).toBe(
      "PO000123-20260307"
    );
  });
});

describe("planReceiptBatchNumbers", () => {
  const base = "PO1-20261116";

  it("gives different items on one delivery the same number", () => {
    const plan = planReceiptBatchNumbers(
      base,
      [
        { id: "l1", itemId: "a" },
        { id: "l2", itemId: "b" }
      ],
      []
    );
    expect([...plan]).toEqual([
      ["l1", base],
      ["l2", base]
    ]);
  });

  it("leaves a line unnumbered once every candidate is taken", () => {
    const taken = Array.from({ length: 20 }, (_, i) => ({
      itemId: "a",
      readableId: i === 0 ? base : `${base}-${i + 1}`
    }));
    const plan = planReceiptBatchNumbers(
      base,
      [{ id: "l1", itemId: "a" }],
      taken
    );
    expect(plan.has("l1")).toBe(false);
  });
});
