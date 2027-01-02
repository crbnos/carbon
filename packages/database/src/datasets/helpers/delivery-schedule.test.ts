// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import { planSeedDeliveries } from "./delivery-schedule";

describe("planSeedDeliveries", () => {
  it("splits a whole quantity weekly, the first rows carrying the remainder", () => {
    expect(
      planSeedDeliveries({
        first: parseDate("2026-12-28"),
        frequency: "Week",
        deliveries: 4,
        quantity: 42
      })
    ).toEqual([
      { date: "2026-12-28", quantity: 11 },
      { date: "2027-01-04", quantity: 11 },
      { date: "2027-01-11", quantity: 10 },
      { date: "2027-01-18", quantity: 10 }
    ]);
  });

  it("adds months from the first date, never chained", () => {
    expect(
      planSeedDeliveries({
        first: parseDate("2027-03-31"),
        frequency: "Month",
        deliveries: 3,
        quantity: 3
      }).map((row) => row.date)
    ).toEqual(["2027-03-31", "2027-04-30", "2027-05-31"]);
  });

  it("moves a weekend delivery to the Friday before, the first to the Monday after", () => {
    expect(
      planSeedDeliveries({
        first: parseDate("2027-01-02"),
        frequency: "Month",
        deliveries: 2,
        quantity: 2
      }).map((row) => row.date)
    ).toEqual(["2027-01-04", "2027-02-02"]);
    expect(
      planSeedDeliveries({
        first: parseDate("2027-01-29"),
        frequency: "Month",
        deliveries: 2,
        quantity: 2
      }).map((row) => row.date)
    ).toEqual(["2027-01-29", "2027-02-26"]);
  });

  it("refuses a quantity that does not split into whole deliveries", () => {
    expect(() =>
      planSeedDeliveries({
        first: parseDate("2026-12-28"),
        frequency: "Week",
        deliveries: 4,
        quantity: 3
      })
    ).toThrow(/does not split/);
  });
});
