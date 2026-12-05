// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { financialReportParamsValidator } from "./accounting.models";

describe("financial report URL params", () => {
  it("keeps real calendar dates", () => {
    expect(
      financialReportParamsValidator.parse({
        startDate: "2028-02-29",
        endDate: "2028-03-31"
      })
    ).toMatchObject({ startDate: "2028-02-29", endDate: "2028-03-31" });
  });

  it("keeps 1900-01-01, the first report date", () => {
    expect(
      financialReportParamsValidator.parse({ endDate: "1900-01-01" })
    ).toMatchObject({ endDate: "1900-01-01" });
  });

  it.each([
    "2026-13-01",
    "2026-02-30",
    "2026-02-29",
    "2026-01-00",
    "2026-1-1",
    "0000-01-01",
    "1899-12-31",
    "last-month",
    ""
  ])("reads %j as no date and keeps the other params", (value) => {
    const parsed = financialReportParamsValidator.safeParse({
      companies: "all",
      startDate: value,
      endDate: value,
      columns: "quarter",
      showTranslated: "true"
    });
    expect(parsed).toEqual({
      success: true,
      data: {
        companies: "all",
        startDate: undefined,
        endDate: undefined,
        columns: "quarter",
        showTranslated: true
      }
    });
  });
});
