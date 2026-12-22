// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToBuffer } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { extractText } from "unpdf";
import { describe, expect, it } from "vitest";
import type { PartialIdTagLabelItem } from "../zpl/PartialIdTagZPL";
import PartialIdTagPDF, { withPartialIdTagQrCodes } from "./PartialIdTagPDF";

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
});
