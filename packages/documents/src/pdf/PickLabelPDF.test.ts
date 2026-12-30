// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabelData } from "@carbon/database/pick-labels";
import type { LabelSize } from "@carbon/utils/labels";
import { renderToBuffer } from "@react-pdf/renderer";
import { createElement } from "react";
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import {
  pickLabel as label,
  labelSize,
  pickLabelLines,
  pickLabelSettings as settings,
  shortPickLabel as short
} from "../labels/pick-label-test-fixture";
import { getPickLabelLayout } from "../labels/PickLabelLayout";
import PickLabelPDF, { getPickLabelPages } from "./PickLabelPDF";

/** The labels' PDF, read back. */
async function render(labels: PickLabelData[], size: LabelSize) {
  const pages = await getPickLabelPages(labels, size, settings);
  return getDocumentProxy(
    new Uint8Array(
      await renderToBuffer(
        createElement(PickLabelPDF, { pages, labelSize: size }) as never
      )
    )
  );
}

/** The first page's runs of text: each one's text and right edge, in points. */
async function runs(labels: PickLabelData[], size: LabelSize) {
  const page = await (await render(labels, size)).getPage(1);
  const { items } = await page.getTextContent();
  return items.flatMap((item) =>
    "str" in item && item.str.trim() !== ""
      ? [{ text: item.str, right: item.transform[4] + item.width }]
      : []
  );
}

/**
 * Each page of the labels' PDF: its size in points, its lines of text, the
 * lines set in a bold face, and how many images (QR codes) it draws.
 */
async function pages(labels: PickLabelData[], size: LabelSize) {
  const pdf = await render(labels, size);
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
        /Bold/.test(fontOf(textItem.fontName) ?? "")
          ? [textItem.str]
          : []
      ),
      codes: (await extractImages(pdf, number)).length
    });
  }
  return result;
}

/** What a PDF page of `label` reads: the extraction folds the footer's gaps. */
const labelLines = (quantity: string[]) =>
  pickLabelLines({ quantity, gap: " " });

// A PDF of pick labels goes to a thermal printer's driver, which prints each
// page on one label: a page must be one label, at the label's size.
describe("PickLabelPDF", () => {
  it("prints one page per label, the label's size, with that label's lines", async () => {
    const printed = await pages([label, short], labelSize("label4x2"));
    expect(printed.map(({ size, lines }) => ({ size, lines }))).toEqual([
      { size: [288, 144], lines: labelLines(["QTY: 20000 EA"]) },
      { size: [288, 144], lines: labelLines(["SHORT: 18000 of 20000 EA"]) }
    ]);
  });

  it("draws the operation's QR code, and none on a line with no operation", async () => {
    const printed = await pages(
      [label, { ...label, jobOperationId: null }],
      labelSize("label3x2")
    );
    expect(printed.map(({ codes }) => codes)).toEqual([1, 0]);
  });

  // A bold line must draw with the font's bold face, or it prints regular.
  it("prints the job, the item, the quantity and the To line in bold", async () => {
    const [printed] = await pages([label], labelSize("label4x2"));
    expect(printed!.bold).toEqual([
      "J000123",
      "DEMO-NUT-01",
      "QTY: 20000 EA",
      "To: HARDWARE INSERTION"
    ]);
  });

  // The built-in Helvetica has no "ł" or "ś" and prints other characters for
  // them: "Zakład Przemyśl" printed as "ZakBad Przemy[l".
  it("prints Central European letters, which Helvetica lacks", async () => {
    const [printed] = await pages(
      [{ ...label, customerName: "Zakład Przemyśl" }],
      labelSize("label4x2")
    );
    expect(printed!.lines).toContain("Zakład Przemyśl");
  });

  // The layout fits text by its count of characters, and wide letters take
  // more room than that count allows. Text past the column prints on the code.
  it("keeps a line of wide letters inside its column, clear of the code", async () => {
    const wide = { ...label, customerName: "W".repeat(20) };
    const { code } = getPickLabelLayout(
      wide,
      { width: 3, height: 2 },
      settings
    );
    const name = (await runs([wide], labelSize("label3x2"))).filter((run) =>
      run.text.startsWith("WW")
    );
    expect(name).not.toEqual([]);
    expect(Math.max(...name.map((run) => run.right))).toBeLessThanOrEqual(
      code!.x * 72
    );
  });
});
