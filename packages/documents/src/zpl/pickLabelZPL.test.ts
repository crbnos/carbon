// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";
import { labelSizes, withLabelDpi } from "@carbon/utils/labels";
import { describe, expect, it } from "vitest";
import {
  canHoldPickLabel,
  generatePickLabelZPL,
  getPickLabelLayout,
  type PickLabelItem,
  pickLabelDestinationLines,
  pickLabelQuantityText
} from "./PickLabelZPL";

const mesUrl = "https://mes.carbon.ms";

const item: PickLabelItem = {
  pickingListLineId: "pll_0123456789abcdefghij",
  pickingListReadableId: "PL000012",
  jobReadableId: "J000123",
  customerName: "Acme Industries",
  partReadableId: "BRKT-0046.D",
  itemReadableId: "CLS-632-2",
  itemName: "Self-clinching nut 6-32",
  quantityPicked: 20000,
  quantityToPick: 20000,
  isShort: false,
  unitOfMeasureCode: "EA",
  jobOperationId: "jo_0123456789abcdefghij",
  operationOrder: 3,
  processName: "Hardware Insertion",
  destinationName: "HARDWARE INSERTION",
  dueDate: "2026-12-01",
  pickedByName: "Jane Doe"
};

const size = (id: string): LabelSize => {
  const found = labelSizes.find((s) => s.id === id);
  if (!found) throw new Error(`Missing label size ${id}`);
  return found;
};

/** Each field's text, in print order. */
function texts(zpl: string) {
  return [...zpl.matchAll(/\^FH\^FD([^^]*)\^FS/g)].map(([, text]) => text);
}

/** Each QR's left edge, magnification and data. */
function qrCodes(zpl: string) {
  return [...zpl.matchAll(/\^FO(\d+),\d+\^BQN,2,(\d+)\^FDMA,([^^]+)\^FS/g)].map(
    ([, x, magnification, url]) => ({
      x: Number(x),
      magnification: Number(magnification),
      url
    })
  );
}

describe("generatePickLabelZPL", () => {
  it("prints the job, the customer, the part, the item, the quantity and where it goes", () => {
    const zpl = generatePickLabelZPL(item, size("label4x2"), mesUrl);
    expect(texts(zpl)).toEqual([
      "J000123",
      "Acme Industries",
      "Part: BRKT-0046.D",
      "CLS-632-2",
      "Self-clinching nut 6-32",
      "QTY: 20000 EA",
      "To: HARDWARE INSERTION",
      "Op 3 Hardware Insertion",
      "Due 2026-12-01  By Jane Doe  PL000012"
    ]);
  });

  it("prints a Short line as picked of to pick", () => {
    const zpl = generatePickLabelZPL(
      { ...item, isShort: true, quantityPicked: 18000 },
      size("label4x2"),
      mesUrl
    );
    expect(texts(zpl)).toContain("SHORT: 18000 of 20000 EA");
  });

  it("opens the operation in the MES from its one code", () => {
    const zpl = generatePickLabelZPL(item, size("label3x2"), mesUrl);
    expect(qrCodes(zpl).map((q) => q.url)).toEqual([
      `${mesUrl}/x/operation/${item.jobOperationId}`
    ]);
  });

  it("prints no code for a line with no operation, and uses the full width", () => {
    const zpl = generatePickLabelZPL(
      { ...item, jobOperationId: null },
      size("label4x2"),
      mesUrl
    );
    expect(qrCodes(zpl)).toEqual([]);
    const layout = getPickLabelLayout(
      { ...item, jobOperationId: null },
      4,
      2,
      mesUrl
    );
    expect(layout.textWidth).toBeCloseTo(4 - 2 * layout.margin);
  });

  it("keeps the code inside the label and above the footer", () => {
    for (const id of ["label3x2", "label4x2", "label100x50mm"]) {
      const labelSize = size(id);
      const layout = getPickLabelLayout(
        item,
        labelSize.width,
        labelSize.height,
        mesUrl
      );
      const footer = layout.lines.find((line) => line.key === "footer");
      expect(layout.code).not.toBeNull();
      expect(layout.code!.x + layout.code!.size).toBeLessThanOrEqual(
        labelSize.width
      );
      expect(layout.code!.y + layout.code!.size).toBeLessThanOrEqual(footer!.y);

      const widthDots = Math.round(labelSize.width * 203);
      for (const qr of qrCodes(generatePickLabelZPL(item, labelSize, mesUrl))) {
        // 53 bytes: QR version 4, 33 modules.
        expect(qr.x + qr.magnification * 33).toBeLessThanOrEqual(widthDots);
      }
    }
  });

  it("sizes a 3 x 2 inch label in a 300 dpi printer's dots", () => {
    const zpl = generatePickLabelZPL(
      item,
      withLabelDpi(size("label3x2"), 300),
      mesUrl
    );
    expect(zpl).toContain("^PW900^LL600");
  });

  it("keeps every line above the bottom of the label", () => {
    for (const id of ["label3x2", "label4x2"]) {
      const labelSize = size(id);
      const layout = getPickLabelLayout(
        item,
        labelSize.width,
        labelSize.height,
        mesUrl
      );
      for (const line of layout.lines) {
        expect(line.y + line.size).toBeLessThanOrEqual(labelSize.height);
      }
    }
  });

  it("cuts long text to the column", () => {
    const layout = getPickLabelLayout(
      { ...item, customerName: "A".repeat(200) },
      3,
      2,
      mesUrl
    );
    const customer = layout.lines.find((line) => line.key === "customer");
    expect(customer!.text.endsWith("...")).toBe(true);
    expect(customer!.text.length).toBeLessThan(200);
  });

  it("escapes field-data control characters in user text", () => {
    const zpl = generatePickLabelZPL(
      { ...item, itemName: "A^B~C_D" },
      size("label4x2"),
      mesUrl
    );
    expect(zpl).toContain("^FH^FDA_5EB_7EC_5FD^FS");
  });
});

describe("pickLabelQuantityText", () => {
  it("prints what was counted, not floating-point noise", () => {
    expect(pickLabelQuantityText({ ...item, quantityPicked: 0.1 + 0.2 })).toBe(
      "QTY: 0.3 EA"
    );
  });

  it("prints no unit when the item has none", () => {
    expect(pickLabelQuantityText({ ...item, unitOfMeasureCode: null })).toBe(
      "QTY: 20000"
    );
  });
});

describe("pickLabelDestinationLines", () => {
  it("prints the work center, then the operation", () => {
    expect(pickLabelDestinationLines(item)).toEqual([
      "To: HARDWARE INSERTION",
      "Op 3 Hardware Insertion"
    ]);
  });

  it("prints the operation on the To line when there is no work center", () => {
    expect(
      pickLabelDestinationLines({ ...item, destinationName: null })
    ).toEqual(["To: Op 3 Hardware Insertion"]);
  });

  it("prints nothing when the line has neither", () => {
    expect(
      pickLabelDestinationLines({
        ...item,
        operationOrder: null,
        processName: null,
        destinationName: null
      })
    ).toEqual([]);
  });
});

describe("canHoldPickLabel", () => {
  it("takes 3 x 2 inch labels and larger", () => {
    expect(canHoldPickLabel(size("label3x2"))).toBe(true);
    expect(canHoldPickLabel(size("label4x2"))).toBe(true);
    expect(canHoldPickLabel(size("label100x50mm"))).toBe(true);
    expect(canHoldPickLabel(size("label2x1"))).toBe(false);
    expect(canHoldPickLabel(size("label50x25mm"))).toBe(false);
  });
});
