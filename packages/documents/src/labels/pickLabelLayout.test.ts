// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  pickLabel as label,
  labelSize,
  pickLabelLines,
  pickLabelSettings as settings,
  shortPickLabel as short
} from "./pick-label-test-fixture";
import { getPickLabelLayout, pickLabelPdfPageSize } from "./PickLabelLayout";

const label3x2 = { width: 3, height: 2 };

describe("getPickLabelLayout", () => {
  // A cut quantity ("SHORT: 18000 of 20...") hides what was asked for: the
  // count is what the station checks the bag against.
  it("wraps a Short quantity too long for the column onto two bold lines, above the footer", () => {
    const layout = getPickLabelLayout(short, label3x2, settings);
    const footer = layout.lines.find((line) => line.key === "footer")!;
    expect(layout.lines.map(({ text }) => text)).toEqual(
      pickLabelLines({ quantity: ["SHORT: 18000", "of 20000 EA"] })
    );
    expect(
      layout.lines.filter((line) => line.bold).map(({ text }) => text)
    ).toEqual([
      "J000123",
      "DEMO-NUT-01",
      "SHORT: 18000",
      "of 20000 EA",
      "To: HARDWARE INSERTION"
    ]);
    const lastText = layout.lines.at(-2)!;
    expect(lastText.y + lastText.size).toBeLessThanOrEqual(footer.y);
  });

  it("gives the text the full width on a line with no operation, which has no code", () => {
    const layout = getPickLabelLayout(
      { ...label, jobOperationId: null },
      { width: 4, height: 2 },
      settings
    );
    // 4" less a 0.08" margin each side.
    expect({ code: layout.code, textWidth: layout.textWidth }).toEqual({
      code: null,
      textWidth: expect.closeTo(3.84)
    });
  });

  it("cuts long text to the column", () => {
    const layout = getPickLabelLayout(
      { ...label, customerName: "A".repeat(200) },
      label3x2,
      settings
    );
    // The 1.78" column fits 26 characters at 0.12" (0.55 of the height
    // each): 23 of the name and the three dots.
    expect(layout.lines.find((line) => line.key === "customer")!.text).toBe(
      `${"A".repeat(23)}...`
    );
  });
});

// A PDF goes to a printer driver that prints each page on one label, and the
// MES download and the print job must agree on that page.
describe("pickLabelPdfPageSize", () => {
  it("prints a 3 x 2 inch label on its own page, the smallest that holds one", () => {
    expect(pickLabelPdfPageSize(labelSize("label3x2"))).toEqual(
      labelSize("label3x2")
    );
  });

  it("prints a 2 x 1 inch label on a 4 x 2 inch page: it is too small for one", () => {
    expect(pickLabelPdfPageSize(labelSize("label2x1"))).toEqual(
      labelSize("label4x2")
    );
  });
});
