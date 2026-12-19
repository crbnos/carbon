// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { withLabelDpi } from "@carbon/utils/labels";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOCUMENT_FORMATS,
  type DocumentFormats
} from "../utils/formats";
import { pickLabel as item, labelSize } from "./pick-label-test-fixture";
import {
  generatePickLabelZPL,
  getPickLabelLayout,
  pickLabelDestinationLines,
  pickLabelPageSize,
  pickLabelPrintSize,
  pickLabelQuantityText
} from "./PickLabelZPL";

const mesUrl = "https://mes.carbon.ms";
const formats = DEFAULT_DOCUMENT_FORMATS;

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

/** What a pick label of `item` prints, with its quantity lines and due date. */
const labelTexts = (quantity: string[], due = "Dec 1, 2026") => [
  "J000123",
  "Acme Industries",
  "Part: BRKT-0046.D",
  "CLS-632-2",
  "Self-clinching nut 6-32",
  ...quantity,
  "To: HARDWARE INSERTION",
  "Op 3 Hardware Insertion",
  `Due ${due}  By Jane Doe  PL000012`
];

const short = { ...item, isShort: true, quantityPicked: 18000 };

describe("generatePickLabelZPL", () => {
  it("prints the job, the customer, the part, the item, the quantity and where it goes", () => {
    const zpl = generatePickLabelZPL(
      item,
      labelSize("label4x2"),
      mesUrl,
      formats
    );
    expect(texts(zpl)).toEqual(labelTexts(["QTY: 20000 EA"]));
  });

  it("prints a Short line as picked of to pick", () => {
    const zpl = generatePickLabelZPL(
      short,
      labelSize("label4x2"),
      mesUrl,
      formats
    );
    expect(texts(zpl)).toEqual(labelTexts(["SHORT: 18000 of 20000 EA"]));
  });

  // A label is read on the floor beside the company's other documents: a
  // comma decimal or a day-first date must read the same on both.
  it("prints the due date and the quantities in the company's formats", () => {
    const german: DocumentFormats = {
      language: "de",
      dateFormat: "dd.MM.yyyy",
      numberFormat: "1.234,56"
    };
    const zpl = generatePickLabelZPL(
      { ...short, quantityPicked: 1.5, quantityToPick: 2.25 },
      labelSize("label4x2"),
      mesUrl,
      german
    );
    expect(texts(zpl)).toEqual(
      labelTexts(["SHORT: 1,5 of 2,25 EA"], "01.12.2026")
    );
  });

  // A cut quantity ("SHORT: 18000 of 20...") hides what was asked for: the
  // count is what the station checks the bag against.
  it("wraps a Short quantity too long for the column onto two bold lines, above the footer", () => {
    const layout = getPickLabelLayout(short, 3, 2, mesUrl, formats);
    const footer = layout.lines.find((line) => line.key === "footer")!;
    expect(
      layout.lines.map(({ text, bold }) => ({ text, bold: bold ?? false }))
    ).toEqual([
      { text: "J000123", bold: true },
      { text: "Acme Industries", bold: false },
      { text: "Part: BRKT-0046.D", bold: false },
      { text: "CLS-632-2", bold: true },
      { text: "Self-clinching nut 6-32", bold: false },
      { text: "SHORT: 18000", bold: true },
      { text: "of 20000 EA", bold: true },
      { text: "To: HARDWARE INSERTION", bold: true },
      { text: "Op 3 Hardware Insertion", bold: false },
      { text: "Due Dec 1, 2026  By Jane Doe  PL000012", bold: false }
    ]);
    const lastText = layout.lines.at(-2)!;
    expect(lastText.y + lastText.size).toBeLessThanOrEqual(footer.y);
  });

  it("opens the operation in the MES from its one code", () => {
    const zpl = generatePickLabelZPL(
      item,
      labelSize("label3x2"),
      mesUrl,
      formats
    );
    expect(qrCodes(zpl).map((q) => q.url)).toEqual([
      "https://mes.carbon.ms/x/operation/jo_0123456789abcdefghij"
    ]);
  });

  it("prints no code for a line with no operation, and uses the full width", () => {
    const noOperation = { ...item, jobOperationId: null };
    const zpl = generatePickLabelZPL(
      noOperation,
      labelSize("label4x2"),
      mesUrl,
      formats
    );
    expect(qrCodes(zpl)).toEqual([]);
    // 4" less a 0.08" margin each side.
    expect(
      getPickLabelLayout(noOperation, 4, 2, mesUrl, formats).textWidth
    ).toBeCloseTo(3.84);
  });

  it("sizes a 3 x 2 inch label in a 300 dpi printer's dots", () => {
    const zpl = generatePickLabelZPL(
      item,
      withLabelDpi(labelSize("label3x2"), 300),
      mesUrl,
      formats
    );
    expect(zpl.slice(0, zpl.indexOf("^FO"))).toBe("^XA^PW900^LL600^MNW^CI28");
  });

  it("cuts long text to the column", () => {
    const layout = getPickLabelLayout(
      { ...item, customerName: "A".repeat(200) },
      3,
      2,
      mesUrl,
      formats
    );
    // The 1.78" column fits 26 characters at 0.12" (0.55 of the height
    // each): 23 of the name and the three dots.
    expect(layout.lines.find((line) => line.key === "customer")!.text).toBe(
      `${"A".repeat(23)}...`
    );
  });

  it("escapes field-data control characters in user text", () => {
    const zpl = generatePickLabelZPL(
      { ...item, itemName: "A^B~C_D" },
      labelSize("label4x2"),
      mesUrl,
      formats
    );
    expect(zpl).toContain("^FH^FDA_5EB_7EC_5FD^FS");
  });
});

describe("pickLabelQuantityText", () => {
  it("prints what was counted, not floating-point noise", () => {
    expect(
      pickLabelQuantityText({ ...item, quantityPicked: 0.1 + 0.2 }, formats)
    ).toBe("QTY: 0.3 EA");
  });

  it("prints no unit when the item has none", () => {
    expect(
      pickLabelQuantityText({ ...item, unitOfMeasureCode: null }, formats)
    ).toBe("QTY: 20000");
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

// A PDF goes to a printer driver that prints each page on one label, and the
// MES download and the print job must agree on that page.
describe("pickLabelPageSize", () => {
  it.each(["label3x2", "label4x2", "label4x6", "label100x50mm", "avery5163"])(
    "prints on a %s page, a label that holds a pick label",
    (id) => {
      expect(pickLabelPageSize(labelSize(id))).toEqual(labelSize(id));
    }
  );

  it.each(["label2x1", "label2x2", "label50x25mm"])(
    "prints on a 4 x 2 inch page for a %s label, too small for one",
    (id) => {
      expect(pickLabelPageSize(labelSize(id))).toEqual(labelSize("label4x2"));
    }
  );
});

describe("pickLabelPrintSize", () => {
  it("draws ZPL at the printer's media size and dpi", () => {
    expect(pickLabelPrintSize("zpl", "label3x2", 300)).toEqual({
      id: "label3x2",
      name: "Label 3x2",
      width: 3,
      height: 2,
      zpl: { dpi: 300, width: 3, height: 2 }
    });
  });

  it("refuses ZPL on media smaller than 3 x 2 inches, naming the media", () => {
    expect(() => pickLabelPrintSize("zpl", "label2x1", 203)).toThrow(
      'A pick label needs a label of at least 3" x 2"; this printer\'s media size is label2x1.'
    );
  });

  it("refuses ZPL on a sheet size, which takes no ZPL", () => {
    expect(() => pickLabelPrintSize("zpl", "avery5163", 203)).toThrow(
      "Media size avery5163 does not support ZPL"
    );
  });
});
