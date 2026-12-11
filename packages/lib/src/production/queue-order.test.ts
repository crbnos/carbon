// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The one card order the ERP priorities board, the MES schedule and Next up share.
import { describe, expect, it } from "vitest";
import { compareQueueCards, queueCardKey } from "./queue-order";

describe("compareQueueCards", () => {
  it("orders by priority, then by sort id", () => {
    expect(
      [
        { priority: 2, sortId: "op_a" },
        { priority: 1, sortId: "op_c" },
        { priority: 1, sortId: "op_b" }
      ]
        .sort(compareQueueCards)
        .map((card) => `${card.priority}:${card.sortId}`)
    ).toEqual(["1:op_b", "1:op_c", "2:op_a"]);
  });
});

describe("queueCardKey", () => {
  it("places a card at its most urgent member's priority and its smallest member id", () => {
    expect(
      queueCardKey([
        { id: "op_c", priority: 5 },
        { id: "op_a", priority: 3 },
        { id: "op_b", priority: 1 }
      ])
    ).toEqual({ priority: 1, sortId: "op_a" });
  });
});
