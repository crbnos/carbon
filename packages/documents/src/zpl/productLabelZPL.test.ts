// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize, ProductLabelItem } from "@carbon/utils/labels";
import { labelDpis, labelSizes, withLabelDpi } from "@carbon/utils/labels";
import { describe, expect, it } from "vitest";
import { resolveTemplate } from "../template";
import {
  fitQrModule,
  generateProductLabelZPL,
  qrModuleCount
} from "./ProductLabelZPL";

const item: ProductLabelItem = {
  itemId: "WIDGET-100",
  revision: "A",
  quantity: 5,
  number: "SN-0001",
  trackedEntityId: "dtClCvNm9blDY0H3FXmDC",
  trackingType: "Serial"
};

const zplSizes = labelSizes.filter((s) => s.zpl);
const size = (id: string): LabelSize => {
  const found = labelSizes.find((s) => s.id === id);
  if (!found) throw new Error(`Missing label size ${id}`);
  return found;
};

/** Template exercising every barcode placement path (right/full/center). */
const allPlacementsTemplate = {
  ...resolveTemplate("trackingLabel", null),
  blocks: [
    { id: "h", type: "labelHeading" as const, visible: true },
    {
      id: "b1",
      type: "labelBarcode" as const,
      visible: true,
      symbology: "code128" as const,
      value: "{label.trackedEntityId}",
      placement: "right" as const
    },
    {
      id: "b2",
      type: "labelBarcode" as const,
      visible: true,
      symbology: "qrcode" as const,
      value: "{label.trackedEntityId}",
      placement: "center" as const
    },
    {
      id: "b3",
      type: "labelBarcode" as const,
      visible: true,
      symbology: "code128" as const,
      value: "{label.trackedEntityId}",
      placement: "full" as const
    }
  ]
};

describe("generateProductLabelZPL", () => {
  // 2 × 1 in and 4 × 2 in at 203 dots an inch.
  it.each([
    ["label2x1", 406, 203],
    ["label4x2", 812, 406]
  ])(
    "emits the standard header of %s (size, no media tracking, UTF-8)",
    (id, width, length) => {
      const zpl = generateProductLabelZPL(item, size(id));
      expect(zpl.startsWith("^XA")).toBe(true);
      expect(zpl).toContain(`^PW${width}`);
      expect(zpl).toContain(`^LL${length}`);
      expect(zpl).toContain("^MNW^CI28");
      expect(zpl.endsWith("^XZ")).toBe(true);
    }
  );

  it("sizes the top-right QR slot from the value length", () => {
    // 54 bytes fits level-M version 4 (62 bytes) = 33 modules. On label2x1
    // (406 dots wide, module 4, margin 20): x = 406 - 33 * 4 - 20 = 254.
    const value = "x".repeat(54);
    const zpl = generateProductLabelZPL(item, size("label2x1"), {
      ...resolveTemplate("trackingLabel", null),
      blocks: [
        {
          id: "q",
          type: "labelBarcode" as const,
          visible: true,
          symbology: "qrcode" as const,
          value,
          placement: "right" as const
        }
      ]
    });
    expect(zpl).toContain(`^FO254,30^BQN,2,4^FH^FDMA,${value}^FS`);
  });

  it("shrinks the top-right QR module until the code fits the label height", () => {
    // 110 bytes needs level-M version 7 = 45 modules. At module 4 that is 180
    // dots, but label2x1 has 203 - 30 - 20 = 153 dots below the QR's top, so
    // the module drops to 3 (135 dots): x = 406 - 135 - 20 = 251.
    const value = "x".repeat(110);
    const zpl = generateProductLabelZPL(item, size("label2x1"), {
      ...resolveTemplate("trackingLabel", null),
      blocks: [
        {
          id: "q",
          type: "labelBarcode" as const,
          visible: true,
          symbology: "qrcode" as const,
          value,
          placement: "right" as const
        }
      ]
    });
    expect(zpl).toContain(`^FO251,30^BQN,2,3^FH^FDMA,${value}^FS`);
  });

  it("never prints a QR taller or wider than its box", () => {
    for (const bytes of [10, 60, 110, 200, 400, 1000]) {
      const value = "x".repeat(bytes);
      const modules = qrModuleCount(bytes);
      for (const [width, height] of [
        [366, 153],
        [153, 366],
        [800, 400],
        [120, 90]
      ] as const) {
        const module = fitQrModule(value, 8, width, height);
        expect(module).toBeGreaterThanOrEqual(1);
        expect(module).toBeLessThanOrEqual(8);
        if (modules <= Math.min(width, height)) {
          expect(module * modules).toBeLessThanOrEqual(Math.min(width, height));
        }
      }
    }
  });

  it("keeps the preferred QR module when the code fits", () => {
    expect(fitQrModule("x".repeat(54), 4, 366, 153)).toBe(4);
  });

  it("QR module size scales with the label stock", () => {
    expect(generateProductLabelZPL(item, size("label2x1"))).toContain(
      "^BQN,2,4"
    );
    expect(generateProductLabelZPL(item, size("label4x2"))).toContain(
      "^BQN,2,8"
    );
  });

  it("fonts and margins scale with the label stock", () => {
    // 2x1 = baseline scale 1; 4x2 = scale 2.
    expect(generateProductLabelZPL(item, size("label2x1"))).toContain(
      "^FO20,30^A0N,25,25"
    );
    expect(generateProductLabelZPL(item, size("label4x2"))).toContain(
      "^FO40,60^A0N,50,50"
    );
  });

  it("emits only integer coordinates and sizes for every placement", () => {
    for (const s of zplSizes) {
      for (const dpi of labelDpis) {
        const zpl = generateProductLabelZPL(
          item,
          withLabelDpi(s, dpi),
          allPlacementsTemplate
        );
        expect(zpl).not.toMatch(/\d+\.\d+/);
      }
    }
  });

  it("escapes a caret in label text so it cannot end the field", () => {
    const zpl = generateProductLabelZPL(
      { ...item, itemId: "AB^CD" },
      size("label2x1")
    );
    expect(zpl).toContain("^FH^FDAB_5ECD^FS");
    expect(zpl).not.toContain("^FDAB^CD");
  });

  it("escapes a caret in a barcode's value so it cannot start a command", () => {
    const zpl = generateProductLabelZPL(
      { ...item, trackedEntityId: "AB^PQ100" },
      size("label2x1")
    );
    expect(zpl).toContain("/x/traveler/AB_5EPQ100^FS");
    expect(zpl).not.toContain("AB^PQ100");
  });

  it("prints a custom field's value alone when its label is empty", () => {
    const template = resolveTemplate("trackingLabel", null);
    const zpl = generateProductLabelZPL(
      { ...item, customFields: { cf1: "Blue" } },
      size("label2x1"),
      {
        ...template,
        blocks: [
          ...template.blocks,
          {
            id: "c",
            type: "customField",
            visible: true,
            fieldId: "cf1",
            label: ""
          }
        ]
      }
    );
    expect(zpl).toContain("^FH^FDBlue^FS");
    expect(zpl).not.toContain(": Blue");
  });

  it("prints the batch expiry, shelf-life type and an item custom field in a field block", () => {
    const template = resolveTemplate("trackingLabel", null);
    const zpl = generateProductLabelZPL(
      {
        ...item,
        expirationDate: "2027-01-10",
        shelfLifeType: "Fixed Shelf Life",
        customFields: { VCE7bU3N3hmDy3QSZF1hs8: "Keep dry" }
      },
      size("label4x2"),
      {
        ...template,
        blocks: [
          ...template.blocks,
          {
            id: "f",
            type: "field",
            visible: true,
            label: "",
            value:
              "{label.expirationDate} {item.shelfLifeType} {item.custom.VCE7bU3N3hmDy3QSZF1hs8}"
          }
        ]
      }
    );
    expect(zpl).toContain("^FH^FD2027-01-10 Fixed Shelf Life Keep dry^FS");
  });

  it("leaves out a labelled field whose value resolves empty, as the PDF does", () => {
    const template = resolveTemplate("trackingLabel", null);
    const zpl = generateProductLabelZPL(item, size("label4x2"), {
      ...template,
      blocks: [
        ...template.blocks,
        {
          id: "f",
          type: "field",
          visible: true,
          label: "Expiry",
          value: "{label.expirationDate}"
        }
      ]
    });
    expect(zpl).not.toContain("Expiry");
  });

  it("draws a denser printer's label in its own dots, same physical size", () => {
    // 2" x 1" at 300 dpi is 600 x 300 dots; scale = min(600/406, 300/203).
    const zpl = generateProductLabelZPL(
      item,
      withLabelDpi(size("label2x1"), 300)
    );
    expect(zpl).toContain("^PW600^LL300");
    expect(zpl).toContain("^FO30,44^A0N,37,37");
  });

  it("keeps a 203 dpi printer's label unchanged", () => {
    const base = size("label4x2");
    expect(withLabelDpi(base, 203)).toBe(base);
    expect(withLabelDpi(base, null)).toBe(base);
  });

  it("widens barcode bars with the printer's dpi", () => {
    const barcode = {
      ...resolveTemplate("trackingLabel", null),
      blocks: [allPlacementsTemplate.blocks[3]!]
    };
    const at = (dpi: number) =>
      generateProductLabelZPL(
        item,
        withLabelDpi(size("label4x2"), dpi),
        barcode
      );
    expect(at(203)).toContain("^BY2^BCN");
    expect(at(600)).toContain("^BY6^BCN");
  });

  it("throws for sizes without ZPL support", () => {
    expect(() => generateProductLabelZPL(item, size("avery5163"))).toThrow();
  });
});
