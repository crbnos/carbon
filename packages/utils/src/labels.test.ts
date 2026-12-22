// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { canResendToPrinter, compareLabelItems } from "./labels";

describe("canResendToPrinter", () => {
  it("refuses a 600 dpi label for a 203 dpi printer", () => {
    expect(canResendToPrinter("zpl", 600, 203)).toBe(false);
  });

  it.each([null, undefined])(
    "sends a label to a printer with no known dpi (%s)",
    (printerDpi) => {
      expect(canResendToPrinter("zpl", 203, printerDpi)).toBe(true);
    }
  );
});

describe("compareLabelItems", () => {
  it("orders labels by item, then by number", () => {
    const labels = [
      { itemId: "RM-200", number: "LOT-A" },
      { itemId: "RM-100", number: "LOT-B" },
      { itemId: "RM-100", number: "LOT-A" }
    ];
    expect(labels.sort(compareLabelItems)).toEqual([
      { itemId: "RM-100", number: "LOT-A" },
      { itemId: "RM-100", number: "LOT-B" },
      { itemId: "RM-200", number: "LOT-A" }
    ]);
  });
});
