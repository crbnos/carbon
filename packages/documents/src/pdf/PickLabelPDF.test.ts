// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabel } from "@carbon/database/pick-labels";
import type { LabelSize } from "@carbon/utils/labels";
import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOCUMENT_FORMATS,
  type DocumentFormats
} from "../utils/formats";
import { pickLabel as item, labelSize } from "../zpl/pick-label-test-fixture";
import PickLabelPDF from "./PickLabelPDF";

/**
 * Each page of the labels' PDF: its size in points, its lines of text, the
 * lines set in Helvetica-Bold, and how many images (QR codes) it draws.
 */
async function pages(
  labels: PickLabel[],
  size: LabelSize,
  formats: DocumentFormats = DEFAULT_DOCUMENT_FORMATS
) {
  const pdf = await getDocumentProxy(
    new Uint8Array(
      await renderToBuffer(
        createElement(PickLabelPDF, {
          labels,
          labelSize: size,
          mesUrl: "https://mes.carbon.ms",
          formats
        }) as never
      )
    )
  );
  const { text } = await extractText(pdf);
  const result = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    // The fonts a page uses are loaded with its operators.
    await page.getOperatorList();
    const fontOf = (fontName: string) =>
      (page.commonObjs.get(fontName) as { name?: string }).name;
    result.push({
      size: [page.view[2], page.view[3]],
      lines: text[number - 1]!.split("\n"),
      bold: items.flatMap((textItem) =>
        "str" in textItem &&
        textItem.str !== "" &&
        fontOf(textItem.fontName) === "Helvetica-Bold"
          ? [textItem.str]
          : []
      ),
      codes: (await extractImages(pdf, number)).length
    });
  }
  return result;
}

/** What a pick label of `item` prints, with its quantity lines and due date. */
const labelLines = (quantity: string[], due = "Dec 1, 2026") => [
  "J000123",
  "Acme Industries",
  "Part: BRKT-0046.D",
  "CLS-632-2",
  "Self-clinching nut 6-32",
  ...quantity,
  "To: HARDWARE INSERTION",
  "Op 3 Hardware Insertion",
  // The text extraction folds the footer's double spaces into one.
  `Due ${due} By Jane Doe PL000012`
];

const short = { ...item, isShort: true, quantityPicked: 18000 };

// A PDF of pick labels goes to a thermal printer's driver, which prints each
// page on one label: a page must be one label, at the label's size.
describe("PickLabelPDF", () => {
  it("prints one page per label, the label's size, with that label's lines", async () => {
    const printed = await pages([item, short], labelSize("label4x2"));
    expect(printed.map(({ size, lines }) => ({ size, lines }))).toEqual([
      { size: [288, 144], lines: labelLines(["QTY: 20000 EA"]) },
      { size: [288, 144], lines: labelLines(["SHORT: 18000 of 20000 EA"]) }
    ]);
  });

  it("draws the operation's QR code, and none on a line with no operation", async () => {
    const printed = await pages(
      [item, { ...item, jobOperationId: null }],
      labelSize("label3x2")
    );
    expect(printed.map(({ codes }) => codes)).toEqual([1, 0]);
  });

  // The built-in Helvetica has no bold weight: a bold line must name the
  // Helvetica-Bold font, or it prints regular.
  it("prints the job, the item, the quantity and the To line in bold", async () => {
    const [printed] = await pages([item], labelSize("label4x2"));
    expect(printed!.bold).toEqual([
      "J000123",
      "CLS-632-2",
      "QTY: 20000 EA",
      "To: HARDWARE INSERTION"
    ]);
  });
});
