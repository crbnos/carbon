// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToBuffer } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import {
  PARTIAL_ID_TAG_LAYOUT,
  type PartialIdTagLabelItem,
  partialIdTagLines
} from "../zpl/PartialIdTagZPL";
import PartialIdTagPDF, {
  partialIdTagLineWidth,
  withPartialIdTagQrCodes
} from "./PartialIdTagPDF";

const item: PartialIdTagLabelItem = {
  id: "pt_7Hq2vXkLm9RtYb3NcW8sPd",
  partialIdTagId: "PT000042",
  customerName: "Acme Aerospace",
  itemReadableId: "BRK-1001.B",
  itemDescription: "Mounting bracket",
  jobReadableId: "J000123",
  jobQuantity: "2000 EA",
  quantity: "500",
  unitOfMeasureCode: "EA",
  batchNumber: "B-0042",
  containerNumber: 2,
  containerCount: 4,
  remarks: "Bagged in fours",
  createdAtText: "12/18/2026 13:05",
  createdByName: "Dana Operator"
};

async function render(labels: PartialIdTagLabelItem[]) {
  const pdf = await renderToBuffer(
    createElement(PartialIdTagPDF, {
      labels: await withPartialIdTagQrCodes(labels, "https://mes.carbon.ms")
    }) as ReactElement
  );
  return new Uint8Array(pdf);
}

/** Every /MediaBox [...] in the raw PDF bytes. */
function mediaBoxes(pdf: Uint8Array): number[][] {
  return [
    ...Buffer.from(pdf)
      .toString("latin1")
      .matchAll(/\/MediaBox \[([^\]]+)\]/g)
  ].map((match) => match[1]!.trim().split(/\s+/).map(Number));
}

describe("PartialIdTagPDF", () => {
  it("prints one 4 x 6 page per tag", async () => {
    const pdf = await render([
      item,
      { ...item, id: "pt_2", containerNumber: 3 }
    ]);
    expect(mediaBoxes(pdf)).toEqual([
      [0, 0, 4 * 72, 6 * 72],
      [0, 0, 4 * 72, 6 * 72]
    ]);
  }, 30000);

  // The PDF draws the lines the ZPL draws: a caption or value written only
  // in the ZPL would be missing here.
  it("prints the tag's captions and values", async () => {
    const { text } = await extractText(await render([item]), {
      mergePages: true
    });
    for (const word of [
      "PARTIAL ID TAG",
      "CUSTOMER",
      "Acme Aerospace",
      "JOB QTY",
      "BATCH: B-0042",
      "Scan to open job",
      "TAG 2 OF 4",
      "REMARKS",
      "Dana Operator"
    ]) {
      expect(text).toContain(word);
    }
  }, 30000);

  it("keeps every line inside the margin and off the QR code", () => {
    const layout = PARTIAL_ID_TAG_LAYOUT;
    for (const line of partialIdTagLines(item)) {
      const right = line.x + partialIdTagLineWidth(line);
      expect(right, line.key).toBeLessThanOrEqual(
        layout.width - layout.margin + 1e-9
      );
      const besideCode =
        line.x < layout.codeX &&
        line.y >= layout.codeY &&
        line.y < layout.codeY + layout.codeSize;
      if (besideCode) {
        expect(right, line.key).toBeLessThanOrEqual(layout.codeX + 1e-9);
      }
    }
  });

  // A part number of wide letters fits the ZPL font's estimate but not
  // Helvetica Bold: wrapped, it would print over the description.
  it("prints a wide part number on one line", async () => {
    const part = "W".repeat(25);
    const pdf = await render([{ ...item, itemReadableId: part }]);
    const page = await (await getDocumentProxy(pdf)).getPage(1);
    const { items } = await page.getTextContent();
    const partRows = new Set(
      items.flatMap((entry) =>
        "str" in entry && entry.str.includes("WW") ? [entry.transform[5]] : []
      )
    );
    expect(partRows.size).toBe(1);
    // Cut with an ellipsis, so the tag never reads as a shorter part number.
    expect(
      items.some((entry) => "str" in entry && entry.str.endsWith("…"))
    ).toBe(true);
    const pastMargin = items.flatMap((entry) =>
      "str" in entry &&
      entry.transform[4] + entry.width >
        (PARTIAL_ID_TAG_LAYOUT.width - PARTIAL_ID_TAG_LAYOUT.margin) * 72 + 0.5
        ? [entry.str]
        : []
    );
    expect(pastMargin).toEqual([]);
  }, 30000);
});
