// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";
import { labelSizes, withLabelDpi } from "@carbon/utils/labels";
import { describe, expect, it } from "vitest";
import {
  formatPartialIdTagStamp,
  generatePartialIdTagZPL,
  type PartialIdTagLabelItem
} from "./PartialIdTagZPL";

const baseUrl = "https://mes.carbon.ms";

const item: PartialIdTagLabelItem = {
  id: "pt_7Hq2vXkLm9RtYb3NcW8sPd",
  partialIdTagId: "PT000042",
  customerName: "Acme Aerospace",
  itemReadableId: "BRK-1001.B",
  itemDescription: "Mounting bracket, machined and deburred",
  jobReadableId: "J000123",
  jobQuantity: "2,000 EA",
  quantity: "500",
  unitOfMeasureCode: "EA",
  batchNumber: null,
  containerNumber: 2,
  containerCount: 4,
  remarks: "Bagged in fours",
  createdAtText: "12/18/2026 13:05",
  createdByName: "Dana Operator"
};

const size = (id: string): LabelSize => {
  const found = labelSizes.find((s) => s.id === id);
  if (!found) throw new Error(`Missing label size ${id}`);
  return found;
};

const zplOf = (overrides: Partial<PartialIdTagLabelItem> = {}) =>
  generatePartialIdTagZPL({ ...item, ...overrides }, size("label4x6"), baseUrl);

describe("generatePartialIdTagZPL", () => {
  it("prints one QR code that opens the tag in the MES", () => {
    const codes = [...zplOf().matchAll(/\^BQN,2,\d+\^FDMA,([^^]+)\^FS/g)];
    expect(codes.map(([, url]) => url)).toEqual([
      `${baseUrl}/x/partial-id-tag/${item.id}`
    ]);
  });

  it("prints the container as TAG n OF N on a black bar", () => {
    const zpl = zplOf({ containerNumber: 2, containerCount: 4 });
    // A box is filled when its border is as thick as the box is high.
    const boxes = [...zpl.matchAll(/\^GB(\d+),(\d+),(\d+),B\^FS/g)];
    expect(boxes.some(([, , high, thickness]) => high === thickness)).toBe(
      true
    );
    expect(zpl).toMatch(/\^FR\^FH\^FDTAG 2 OF 4\^FS/);
  });

  it("leaves the customer blank when the job has none", () => {
    const zpl = zplOf({ customerName: null });
    expect(zpl).toContain("^FH^FDCUSTOMER^FS");
    expect(zpl).not.toMatch(/null|undefined/);
  });

  it("prints the batch number only for a batch part", () => {
    const batch = zplOf({ batchNumber: "B-0042" });
    expect(batch.match(/BATCH: B-0042/g)).toHaveLength(1);
    expect(zplOf({ batchNumber: null })).not.toContain("BATCH");
  });

  it.each([
    [203, "^PW812^LL1218"],
    [300, "^PW1200^LL1800"]
  ])("draws a 4 x 6 label at the printer's dpi (%j)", (dpi, header) => {
    const zpl = generatePartialIdTagZPL(
      item,
      withLabelDpi(size("label4x6"), dpi),
      baseUrl
    );
    expect(zpl).toContain(header);
  });
});

describe("formatPartialIdTagStamp", () => {
  // Chicago is UTC-6 in December: 02:30 UTC on the 19th is 20:30 on the 18th.
  it.each([
    ["2026-12-18T19:05:00Z", "12/18/2026 13:05"],
    ["2026-12-19T02:30:00.123456+00:00", "12/18/2026 20:30"]
  ])("stamps the tag in the job location's time zone (%j)", (at, stamp) => {
    expect(
      formatPartialIdTagStamp(at, "America/Chicago", {
        language: "en",
        dateFormat: "MM/dd/yyyy"
      })
    ).toBe(stamp);
  });
});
