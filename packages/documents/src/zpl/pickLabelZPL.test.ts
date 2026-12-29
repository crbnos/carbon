// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { withLabelDpi } from "@carbon/utils/labels";
import { describe, expect, it } from "vitest";
import {
  pickLabel as label,
  labelSize,
  pickLabelLines,
  pickLabelSettings as settings,
  shortPickLabel as short
} from "../labels/pick-label-test-fixture";
import { generatePickLabelZPL } from "./PickLabelZPL";

/** Each field's text, in print order. */
function texts(zpl: string) {
  return [...zpl.matchAll(/\^FH\^FD([^^]*)\^FS/g)]
    .map(([, text]) => text!)
    .filter((text) => !text.startsWith("MA,"));
}

/** Each QR code's data, its ^FH escapes read back. */
function qrUrls(zpl: string) {
  return [...zpl.matchAll(/\^BQN,2,\d+\^FH\^FDMA,([^^]+)\^FS/g)].map(
    ([, url]) =>
      url!.replace(/_([0-9A-F]{2})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
  );
}

describe("generatePickLabelZPL", () => {
  it("prints the job, the customer, the part, the item, the quantity and where it goes", () => {
    const zpl = generatePickLabelZPL(label, labelSize("label4x2"), settings);
    expect(texts(zpl)).toEqual(pickLabelLines());
  });

  it("prints a Short line as picked of to pick", () => {
    const zpl = generatePickLabelZPL(short, labelSize("label4x2"), settings);
    expect(texts(zpl)).toEqual(
      pickLabelLines({ quantity: ["SHORT: 18000 of 20000 EA"] })
    );
  });

  it("prints no unit when the item has none", () => {
    const zpl = generatePickLabelZPL(
      { ...label, unitOfMeasureCode: null },
      labelSize("label4x2"),
      settings
    );
    expect(texts(zpl)).toEqual(pickLabelLines({ quantity: ["QTY: 20000"] }));
  });

  // A cut quantity hides the unit the station counts in.
  it("wraps a quantity and unit too long for the column onto two lines, the unit on the second", () => {
    const zpl = generatePickLabelZPL(
      { ...label, quantityPicked: 1234567890, unitOfMeasureCode: "CARTON" },
      labelSize("label3x2"),
      settings
    );
    expect(texts(zpl)).toEqual(
      pickLabelLines({ quantity: ["QTY: 1234567890", "CARTON"] })
    );
  });

  // `destinationName` is the work center, else the lineside bin: null means
  // the line has neither.
  it("prints the operation on the To line when there is neither a work center nor a lineside bin", () => {
    const zpl = generatePickLabelZPL(
      { ...label, destinationName: null },
      labelSize("label4x2"),
      settings
    );
    expect(texts(zpl)).toEqual(
      pickLabelLines({ destination: ["To: Op 3 Hardware Insertion"] })
    );
  });

  it("prints no destination for a line with neither a work center nor an operation", () => {
    const zpl = generatePickLabelZPL(
      {
        ...label,
        operationOrder: null,
        processName: null,
        destinationName: null
      },
      labelSize("label4x2"),
      settings
    );
    expect(texts(zpl)).toEqual(pickLabelLines({ destination: [] }));
  });

  // A label is read on the floor beside the company's other documents: a
  // comma decimal or a day-first date must read the same on both.
  it("prints the due date and the quantities in the company's formats", () => {
    const zpl = generatePickLabelZPL(
      { ...short, quantityPicked: 1.5, quantityToPick: 2.25 },
      labelSize("label4x2"),
      {
        ...settings,
        formats: {
          language: "de",
          dateFormat: "dd.MM.yyyy",
          numberFormat: "1.234,56"
        }
      }
    );
    expect(texts(zpl)).toEqual(
      pickLabelLines({ quantity: ["SHORT: 1,5 of 2,25 EA"], due: "01.12.2026" })
    );
  });

  it("opens the operation in the MES from its one code", () => {
    const zpl = generatePickLabelZPL(label, labelSize("label3x2"), settings);
    expect(qrUrls(zpl)).toEqual([
      "https://mes.carbon.ms/x/operation/jo_0123456789abcdefghij"
    ]);
  });

  it("prints no code for a line with no operation", () => {
    const zpl = generatePickLabelZPL(
      { ...label, jobOperationId: null },
      labelSize("label4x2"),
      settings
    );
    expect(qrUrls(zpl)).toEqual([]);
  });

  it("sizes a 3 x 2 inch label in a 300 dpi printer's dots", () => {
    const zpl = generatePickLabelZPL(
      label,
      withLabelDpi(labelSize("label3x2"), 300),
      settings
    );
    expect(zpl.slice(0, zpl.indexOf("^FO"))).toBe("^XA^PW900^LL600^MNW^CI28");
  });

  it("escapes field-data control characters in user text", () => {
    const zpl = generatePickLabelZPL(
      { ...label, itemName: "A^B~C_D" },
      labelSize("label4x2"),
      settings
    );
    expect(zpl).toContain("^FH^FDA_5EB_7EC_5FD^FS");
  });
});
