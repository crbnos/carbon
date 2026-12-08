// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { businessDay, toIsoDate } from "./date-utils.ts";

it("toIsoDate converts a pg DATE (local-midnight Date object) to YYYY-MM-DD", () => {
  // node-postgres constructs DATE columns as new Date(y, m, d) — LOCAL midnight
  const localMidnight = new Date(2026, 6, 7);
  expect(toIsoDate(localMidnight)).toBe("2026-07-07");
});

it("toIsoDate is stable across month/day padding", () => {
  expect(toIsoDate(new Date(2026, 0, 3))).toBe("2026-01-03");
  expect(toIsoDate(new Date(2026, 11, 31))).toBe("2026-12-31");
});

it("toIsoDate passes date strings through", () => {
  expect(toIsoDate("2026-07-07")).toBe("2026-07-07");
  // timestamps are truncated to the date part
  expect(toIsoDate("2026-07-07T00:00:00.000Z")).toBe("2026-07-07");
});

it("toIsoDate maps null/undefined to null", () => {
  expect(toIsoDate(null)).toBeNull();
  expect(toIsoDate(undefined)).toBeNull();
});

it("businessDay: the factory's calendar day, not UTC's", () => {
  // Pack's real case: ends 2026-07-20 21:34 UTC = 2026-07-21 03:04 IST.
  // The message must say the 21st for an Indian factory, the 20th for UTC.
  const packEnd = "2026-07-20T21:34:00.000Z";
  expect(businessDay(packEnd, "Asia/Kolkata")).toBe("2026-07-21");
  expect(businessDay(packEnd, "UTC")).toBe("2026-07-20");
  // Zones behind UTC flip the other way
  expect(businessDay("2026-07-21T02:00:00.000Z", "America/New_York")).toBe(
    "2026-07-20"
  );
});
