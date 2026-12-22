// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pick beyond stock is refused only when the company blocks it. The refusal
// says what is short, what was not counted, and what the screen it came from
// lets the picker do: a pick can be marked Short, a Short can enter less, a
// scan can be scanned again.

import { describe, expect, it } from "vitest";
import { type PickShortfall, pickRefusalMessage } from "./inventory.service";

function shortfall(overrides: Partial<PickShortfall> = {}): PickShortfall {
  return {
    item: "P-100",
    available: 2,
    need: 6,
    picked: 0,
    via: { from: "pick" },
    belowZero: [],
    inStock: 2,
    notCounted: { inUnits: 0, inspected: 0, shared: 0, projects: 0 },
    projectLine: false,
    ...overrides
  };
}

describe("what is short", () => {
  it.each<[string, Partial<PickShortfall>, string]>([
    [
      "some stock",
      {},
      "Only 2 of P-100 is in stock to pick, and the pick needs 6."
    ],
    [
      "no stock",
      { available: 0 },
      "None of P-100 is in stock to pick, and the pick needs 6."
    ],
    [
      "stock below zero overall",
      { available: -3 },
      "None of P-100 is in stock to pick, and the pick needs 6."
    ],
    [
      "a line partly picked",
      { picked: 2, need: 4, available: 0 },
      "None of P-100 is in stock to pick, and the pick needs 4 more on top of the 2 already picked."
    ],
    [
      "a scan",
      { via: { from: "scan" }, available: 4, need: 5 },
      "Only 4 of P-100 is in stock to pick, and the scan needs 5."
    ],
    [
      "a scan's shared lines",
      {
        via: { from: "mixedScan", total: 5, project: null },
        available: 1,
        need: 2
      },
      "Only 1 of P-100 is in stock to pick for lines outside a project, and they need 2 of the 5 scanned."
    ],
    [
      "a scan's project lines",
      {
        via: { from: "mixedScan", total: 5, project: "Apollo" },
        available: 1,
        need: 3
      },
      "Only 1 of P-100 is in stock to pick for lines of project Apollo, and they need 3 of the 5 scanned."
    ]
  ])("%s", (_, overrides, head) => {
    const message = pickRefusalMessage(shortfall(overrides));
    expect(message.slice(0, head.length + 1)).toBe(`${head} `);
  });
});

describe("advice from where the pick came", () => {
  it.each<[string, Partial<PickShortfall>, string]>([
    ["a pick", {}, "Correct the stock count, or mark the line Short."],
    [
      "a Short: what may be entered",
      { via: { from: "markShort" }, need: 3 },
      "Enter at most 2, or correct the stock count first."
    ],
    [
      "a Short on a line partly picked: the total the line may reach",
      { via: { from: "markShort" }, picked: 1, available: 1, need: 3 },
      "Enter at most 2, or correct the stock count first."
    ],
    [
      "a Short with stock below zero: what was picked",
      { via: { from: "markShort" }, picked: 1, available: -2, need: 3 },
      "Enter at most 1, or correct the stock count first."
    ],
    [
      "a scan: what a new scan may take",
      { via: { from: "scan" }, available: 4, need: 5 },
      "Scan again and take at most 4, or correct the stock count first."
    ],
    [
      "a scan with nothing to take",
      { via: { from: "scan" }, available: 0, need: 5 },
      "Correct the stock count before scanning again."
    ],
    [
      "a scan over several stock owners: no count is safe",
      { via: { from: "mixedScan", total: 5, project: null }, need: 3 },
      "Correct the stock count, or pick the lines one at a time."
    ]
  ])("%s", (_, overrides, advice) => {
    const message = pickRefusalMessage(shortfall(overrides));
    expect(message.slice(-(advice.length + 1))).toBe(` ${advice}`);
  });
});

describe("stock below zero", () => {
  it("names the place and what it cancels", () => {
    expect(
      pickRefusalMessage(
        shortfall({
          available: 0,
          need: 3,
          belowZero: [{ place: "Shelf B", quantity: -3 }],
          inStock: 3
        })
      )
    ).toBe(
      "None of P-100 is in stock to pick, and the pick needs 3. Below zero: Shelf B at -3. That cancels 3 of the 3 in stock elsewhere. Correct the stock count, or mark the line Short."
    );
  });

  it("claims nothing cancelled when no stock is elsewhere", () => {
    expect(
      pickRefusalMessage(
        shortfall({
          available: -3,
          need: 2,
          belowZero: [{ place: "Shelf B", quantity: -3 }],
          inStock: 0
        })
      )
    ).toBe(
      "None of P-100 is in stock to pick, and the pick needs 2. Below zero: Shelf B at -3. Correct the stock count, or mark the line Short."
    );
  });

  it("names stock in no storage unit, and cancels no more than is elsewhere", () => {
    expect(
      pickRefusalMessage(
        shortfall({
          available: -1,
          need: 2,
          belowZero: [
            { place: "Shelf B", quantity: -4 },
            { place: null, quantity: -2 }
          ],
          inStock: 5
        })
      )
    ).toBe(
      "None of P-100 is in stock to pick, and the pick needs 2. Below zero: Shelf B at -4 and stock with no storage unit at -2. Those cancel 5 of the 5 in stock elsewhere. Correct the stock count, or mark the line Short."
    );
  });
});

describe("stock not counted", () => {
  it("names each reason, and advises making it available", () => {
    expect(
      pickRefusalMessage(
        shortfall({
          available: 0,
          need: 2,
          inStock: 0,
          notCounted: { inUnits: 8, inspected: 5, shared: 0, projects: 3 }
        })
      )
    ).toBe(
      "None of P-100 is in stock to pick, and the pick needs 2. Not counted: 8 in inactive or non-nettable storage units, 5 held for inspection, 3 that belongs to projects. Make that stock available, or mark the line Short."
    );
  });

  it("calls other projects' stock other, on a project's line", () => {
    expect(
      pickRefusalMessage(
        shortfall({
          available: 0,
          need: 2,
          inStock: 0,
          projectLine: true,
          notCounted: { inUnits: 0, inspected: 0, shared: 5, projects: 3 }
        })
      )
    ).toBe(
      "None of P-100 is in stock to pick, and the pick needs 2. Not counted: 5 of shared stock, which a project's line does not take, 3 that belongs to other projects. Make that stock available, or mark the line Short."
    );
  });

  it("offers both remedies with stock below zero too, from every screen", () => {
    const both = shortfall({
      available: -3,
      need: 2,
      inStock: 0,
      belowZero: [{ place: "Shelf B", quantity: -3 }],
      notCounted: { inUnits: 5, inspected: 0, shared: 0, projects: 0 }
    });
    expect(pickRefusalMessage(both)).toMatch(
      / Correct the stock count, make that stock available, or mark the line Short\.$/
    );
    expect(pickRefusalMessage({ ...both, via: { from: "markShort" } })).toMatch(
      / Enter at most 0, correct the stock count, or make that stock available first\.$/
    );
    expect(pickRefusalMessage({ ...both, via: { from: "scan" } })).toMatch(
      / Correct the stock count, or make that stock available before scanning again\.$/
    );
  });
});
