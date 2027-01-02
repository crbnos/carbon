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
  partialIdTagLines,
  partialIdTagTexts
} from "../labels/PartialIdTagLayout";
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
  // Helvetica Bold at the ZPL's size: the PDF prints it smaller, whole, on
  // one line, never wrapped over the description nor past the margin.
  it("prints a wide part number whole on one line", async () => {
    const part = "W".repeat(25);
    expect(partialIdTagTexts({ ...item, itemReadableId: part }).part).toBe(
      part
    );
    const items = await textItems(
      await render([{ ...item, itemReadableId: part }])
    );
    const partRows = items.filter((entry) => entry.str.includes("WW"));
    expect(partRows.map((entry) => entry.str).join("")).toBe(part);
    expect(new Set(partRows.map((entry) => entry.transform[5])).size).toBe(1);
    expect(items.filter((entry) => entry.str.includes("…"))).toEqual([]);
    expect(pastMargin(items)).toEqual([]);
  }, 30000);

  // 24 capitals fit the ZPL's estimate (26 at the part's size), but run past
  // the line in Helvetica Bold at that size: the PDF cut them with "…".
  it("prints whole the all-caps part and customer the ZPL prints whole", async () => {
    const tag = {
      ...item,
      itemReadableId: "HX-4400-BRKT-ASSY-REV-AB",
      customerName: "NORTHWEST PRECISION AEROSPACE"
    };
    const texts = partialIdTagTexts(tag);
    expect({ part: texts.part, customer: texts.customer }).toEqual({
      part: tag.itemReadableId,
      customer: tag.customerName
    });
    const items = await textItems(await render([tag]));
    const printed = items.map((entry) => entry.str);
    expect(printed).toContain(tag.itemReadableId);
    expect(printed).toContain(tag.customerName);
    expect(printed.filter((str) => str.includes("…"))).toEqual([]);
    expect(pastMargin(items)).toEqual([]);
  }, 30000);

  // A tag saved when its part had no unit prints the bare quantity in both
  // formats.
  it("prints the bare quantity of a tag with no unit, as the ZPL does", async () => {
    const tag = { ...item, unitOfMeasureCode: null };
    expect(partialIdTagTexts(tag).quantity).toBe("500");
    const items = await textItems(await render([tag]));
    expect(items.map((entry) => entry.str)).toContain("500");
  }, 30000);
});

type TextItem = { str: string; transform: number[]; width: number };

/** Every run of text on the first page, with its place and width in points. */
async function textItems(pdf: Uint8Array): Promise<TextItem[]> {
  const page = await (await getDocumentProxy(pdf)).getPage(1);
  const { items } = await page.getTextContent();
  return items.flatMap((entry) => ("str" in entry ? [entry] : []));
}

/** The runs of text that end past the right margin. */
function pastMargin(items: TextItem[]): string[] {
  const right =
    (PARTIAL_ID_TAG_LAYOUT.width - PARTIAL_ID_TAG_LAYOUT.margin) * 72 + 0.5;
  return items.flatMap((entry) =>
    entry.transform[4]! + entry.width > right ? [entry.str] : []
  );
}
