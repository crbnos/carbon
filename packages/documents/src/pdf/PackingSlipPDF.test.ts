// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToBuffer } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { extractText } from "unpdf";
import { describe, expect, it } from "vitest";
import { SAMPLE_PACKING_SLIP } from "./packingSlip.samples";
import PackingSlipPDF from "./PackingSlipPDF";

// The sample ships two lines; "line-2" is UN1263 Paint, class 3, PG II.
const DESCRIPTION = "UN1263, Paint, 3, PG II";
const TELEPHONE = "+1 800 555 0199";

/** What a carrier reads about dangerous goods on the printed document. */
async function printed(overrides: Record<string, unknown> = {}) {
  const pdf = await renderToBuffer(
    createElement(PackingSlipPDF, {
      ...SAMPLE_PACKING_SLIP,
      ...overrides
    } as never) as ReactElement
  );
  const { text } = await extractText(new Uint8Array(pdf), { mergePages: true });
  return {
    description: text.includes(DESCRIPTION),
    telephone: text.includes(TELEPHONE)
  };
}

const shipping = (lineId: string, shippedQuantity: number) =>
  SAMPLE_PACKING_SLIP.shipmentLines.map(
    (line: { id: string; shippedQuantity: number }) =>
      line.id === lineId ? { ...line, shippedQuantity } : line
  );

describe("dangerous goods on a packing slip", () => {
  it("prints the description of the line and the emergency telephone", async () => {
    expect(await printed()).toEqual({ description: true, telephone: true });
  }, 30000);

  // The telephone is for the goods the slip lists. A line that did not ship
  // is not on the slip.
  it("prints neither when the dangerous goods line did not ship", async () => {
    expect(await printed({ shipmentLines: shipping("line-2", 0) })).toEqual({
      description: false,
      telephone: false
    });
  }, 30000);

  it("prints no telephone when the shipment has no dangerous goods", async () => {
    expect(await printed({ dangerousGoods: {} })).toEqual({
      description: false,
      telephone: false
    });
  }, 30000);

  it("prints the description alone when the company has no telephone", async () => {
    expect(await printed({ emergencyPhone: null })).toEqual({
      description: true,
      telephone: false
    });
  }, 30000);

  // A name with a technical name is often longer than the column. The class
  // and the packing group are at the end, so the text wraps and is never cut.
  it("prints a long description to its last element", async () => {
    const pdf = await renderToBuffer(
      createElement(PackingSlipPDF, {
        ...SAMPLE_PACKING_SLIP,
        dangerousGoods: {
          "line-2": {
            ...SAMPLE_PACKING_SLIP.dangerousGoods["line-2"],
            properShippingName:
              "Environmentally hazardous substance, liquid, n.o.s.",
            technicalName:
              "contains zinc pyrithione and 2-octyl-2H-isothiazol-3-one in a solvent",
            hazardClass: "9",
            packingGroup: "III",
            marinePollutant: true
          }
        }
      } as never) as ReactElement
    );
    const { text } = await extractText(new Uint8Array(pdf), {
      mergePages: true
    });

    expect(text.replace(/\s+/g, " ")).toContain(
      "in a solvent), 9, PG III, Marine Pollutant"
    );
  }, 30000);

  // Only the packing slip is a transport document.
  it.each(["deliveryTicket", "receivingReport"])(
    "prints neither on a %s",
    async (documentType) => {
      expect(await printed({ documentType })).toEqual({
        description: false,
        telephone: false
      });
    },
    30000
  );
});
