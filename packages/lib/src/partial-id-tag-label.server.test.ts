// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_DOCUMENT_FORMATS } from "@carbon/documents/utils";
import { describe, expect, it } from "vitest";
import {
  comparePartialIdTagsForPrint,
  type PartialIdTagRow,
  toPartialIdTagLabel
} from "./partial-id-tag-label.server";

const tag = (
  id: string,
  createdAt: string,
  saveKey: string | null,
  containerNumber: number
) => ({ id, createdAt, saveKey, containerNumber });

describe("comparePartialIdTagsForPrint", () => {
  it("keeps each save's tags together when two saves share a createdAt", () => {
    const at = "2026-12-22T10:00:00+00:00";
    const tags = [
      tag("a", at, "save-b", 1),
      tag("b", at, "save-a", 2),
      tag("c", at, "save-b", 2),
      tag("d", at, "save-a", 1)
    ];
    expect(tags.sort(comparePartialIdTagsForPrint).map((t) => t.id)).toEqual([
      "d",
      "b",
      "a",
      "c"
    ]);
  });
});

const row: PartialIdTagRow = {
  id: "pt_1",
  partialIdTagId: "PT000042",
  quantity: 500,
  unitOfMeasureCode: "EA",
  containerNumber: 2,
  containerCount: 4,
  remarks: null,
  status: "Active",
  createdAt: "2026-12-18T19:05:00Z",
  job: {
    jobId: "J000123",
    quantity: 2000,
    unitOfMeasureCode: "EA",
    location: { timezone: "America/Chicago" },
    customer: { name: "Acme Aerospace" }
  },
  item: {
    readableIdWithRevision: "BRK-1001.B",
    name: "Mounting bracket",
    unitOfMeasureCode: "BOX"
  },
  trackedEntity: null,
  createdByUser: { fullName: "Dana Operator" }
};

const unitOf = (over: Partial<PartialIdTagRow>) =>
  toPartialIdTagLabel(
    { ...row, ...over },
    { formats: DEFAULT_DOCUMENT_FORMATS, companyTimeZone: null }
  ).unitOfMeasureCode;

describe("toPartialIdTagLabel", () => {
  it("prints the tag's own unit", () => {
    expect(unitOf({})).toBe("EA");
  });

  // The save takes the part's unit; a part that had none then may have one now.
  it("prints the part's unit for a tag saved with none", () => {
    expect(unitOf({ unitOfMeasureCode: null })).toBe("BOX");
  });

  it("prints no unit when neither the tag nor its part has one", () => {
    expect(
      unitOf({
        unitOfMeasureCode: null,
        item: { ...row.item!, unitOfMeasureCode: null }
      })
    ).toBeNull();
  });

  it("stamps the tag in the company's time zone when its location has none", () => {
    const label = toPartialIdTagLabel(
      { ...row, job: { ...row.job, location: null } },
      { formats: DEFAULT_DOCUMENT_FORMATS, companyTimeZone: "Europe/Berlin" }
    );
    expect(label.createdAtText).toBe("Dec 18, 2026 20:05");
  });
});
