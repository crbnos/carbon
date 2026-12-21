// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { financialReportParamsValidator } from "./accounting.models";
import { ledgerDrawerDates } from "./accounting.utils";

// The company's today, in its own zone, as the loaders read it.
const TODAY = "2026-11-23";

const datesFor = (
  statement: Parameters<typeof ledgerDrawerDates>[0],
  search: string
) => {
  const parsed = financialReportParamsValidator.safeParse(
    Object.fromEntries(new URLSearchParams(search))
  );
  return ledgerDrawerDates(
    statement,
    parsed.success ? parsed.data : null,
    async () => TODAY
  );
};

describe("income statement ledger drawer", () => {
  it.each([
    ["no dates", "", "2026-06-01", "2026-11-23"],
    ["an end date only", "?endDate=2026-03-31", "2025-10-01", "2026-03-31"],
    ["a start date only", "?startDate=2026-01-01", "2026-01-01", "2026-11-23"],
    ["a malformed end date", "?endDate=last-month", "2026-06-01", "2026-11-23"],
    [
      "an impossible end date",
      "?endDate=2026-02-30",
      "2026-06-01",
      "2026-11-23"
    ],
    [
      "an impossible start date",
      "?startDate=2026-13-01&endDate=2026-03-31",
      "2025-10-01",
      "2026-03-31"
    ],
    [
      "a malformed start date",
      "?startDate=last-month&endDate=2026-03-31",
      "2025-10-01",
      "2026-03-31"
    ]
  ])(
    "reads the report's window when the URL has %s",
    async (_case, search, startDate, endDate) => {
      expect(await datesFor("incomeStatement", search)).toEqual({
        startDate,
        endDate
      });
    }
  );
});

describe("balance sheet ledger drawer", () => {
  it.each([
    ["no end date", ""],
    ["a malformed end date", "?endDate=last-month"],
    ["an impossible end date", "?endDate=2026-02-30"]
  ])(
    "reads from inception through the company's today when the URL has %s",
    async (_case, search) => {
      expect(await datesFor("balanceSheet", search)).toEqual({
        startDate: null,
        endDate: TODAY
      });
    }
  );

  it("reads through the URL's end date", async () => {
    expect(await datesFor("balanceSheet", "?endDate=2026-03-31")).toEqual({
      startDate: null,
      endDate: "2026-03-31"
    });
  });
});
