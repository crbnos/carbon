// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  computeReportPeriodBuckets,
  defaultReportRange,
  MAX_REPORT_PERIOD_BUCKETS,
  postingYearRefusal
} from "./accounting";

describe("postingYearRefusal", () => {
  it.each([
    ["0025-12-16", 25],
    ["0202-12-16", 202],
    ["1899-12-31", 1899]
  ])("refuses %s and names its year", (date, year) => {
    expect(postingYearRefusal(date)).toBe(
      `The year ${year} is before 1900. Check the date and enter all four digits of the year.`
    );
  });

  // A value that is no date is for the field's own check to refuse.
  it.each([["1900-01-01"], ["2026-12-16"], [""], ["12/16/25"]])(
    "accepts %j",
    (date) => {
      expect(postingYearRefusal(date)).toBeNull();
    }
  );
});

describe("defaultReportRange", () => {
  it("spans the current partial month plus the five preceding whole months", () => {
    // End mid-month → start is the 1st of the month five months earlier.
    expect(defaultReportRange("2026-08-09")).toEqual({
      startDate: "2026-03-01",
      endDate: "2026-08-09"
    });
  });
});

describe("computeReportPeriodBuckets — month", () => {
  it("returns empty for an inverted range", () => {
    expect(
      computeReportPeriodBuckets("2026-03-01", "2026-01-01", "month", 1)
    ).toEqual([]);
  });

  it("keeps the most recent buckets when the cap is exceeded", () => {
    const buckets = computeReportPeriodBuckets(
      "2000-01-01",
      "2026-12-31",
      "month",
      1
    );
    expect(buckets).toHaveLength(MAX_REPORT_PERIOD_BUCKETS);
    expect(buckets[buckets.length - 1]?.end).toBe("2026-12-31");
    expect(buckets[0]?.key).toBe("2022-01");
  });
});

describe("computeReportPeriodBuckets — quarter", () => {
  it("uses calendar quarters for a January fiscal start", () => {
    const buckets = computeReportPeriodBuckets(
      "2026-01-01",
      "2026-12-31",
      "quarter",
      1
    );
    expect(buckets.map((b) => [b.key, b.start, b.end, b.quarter])).toEqual([
      ["FY2026-Q1", "2026-01-01", "2026-03-31", 1],
      ["FY2026-Q2", "2026-04-01", "2026-06-30", 2],
      ["FY2026-Q3", "2026-07-01", "2026-09-30", 3],
      ["FY2026-Q4", "2026-10-01", "2026-12-31", 4]
    ]);
  });

  it("uses fiscal quarters for an April fiscal start", () => {
    // April start: Q1 = Apr-Jun, Q2 = Jul-Sep, Q3 = Oct-Dec, Q4 = Jan-Mar.
    // FY named by its ending calendar year: Apr 2025 belongs to FY2026.
    const buckets = computeReportPeriodBuckets(
      "2025-04-01",
      "2026-03-31",
      "quarter",
      4
    );
    expect(buckets.map((b) => [b.key, b.start, b.end])).toEqual([
      ["FY2026-Q1", "2025-04-01", "2025-06-30"],
      ["FY2026-Q2", "2025-07-01", "2025-09-30"],
      ["FY2026-Q3", "2025-10-01", "2025-12-31"],
      ["FY2026-Q4", "2026-01-01", "2026-03-31"]
    ]);
  });
});

describe("computeReportPeriodBuckets — year", () => {
  it("splits on fiscal-year boundaries for a January start", () => {
    const buckets = computeReportPeriodBuckets(
      "2024-01-01",
      "2026-06-30",
      "year",
      1
    );
    expect(buckets.map((b) => [b.key, b.start, b.end, b.isPartial])).toEqual([
      ["FY2024", "2024-01-01", "2024-12-31", false],
      ["FY2025", "2025-01-01", "2025-12-31", false],
      ["FY2026", "2026-01-01", "2026-06-30", true]
    ]);
  });
});
