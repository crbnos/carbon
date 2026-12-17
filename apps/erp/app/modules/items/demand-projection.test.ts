// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { mergeDemandProjections } from "./items.service";

const forecast = (periodId: string, forecastQuantity: number | null) => ({
  id: `df_${periodId}`,
  itemId: "item_1",
  locationId: "loc_1",
  periodId,
  forecastQuantity
});

const projection = (
  periodId: string,
  forecastQuantity: number | null,
  id = `dp_${periodId}`
) => ({
  id,
  itemId: "item_1",
  locationId: "loc_1",
  periodId,
  forecastQuantity
});

describe("mergeDemandProjections", () => {
  it("ignores zero, negative and null projections", () => {
    const merged = mergeDemandProjections(
      [forecast("p1", 10)],
      [
        projection("p1", 0, "dp_zero"),
        projection("p1", -3, "dp_neg"),
        projection("p2", null, "dp_null"),
        projection("p3", 0, "dp_zero_2")
      ]
    );

    expect(merged).toEqual([forecast("p1", 10)]);
  });

  it("treats a null forecast quantity as zero when adding a projection", () => {
    const merged = mergeDemandProjections(
      [forecast("p1", null)],
      [projection("p1", 6)]
    );

    expect(merged).toEqual([{ ...forecast("p1", null), forecastQuantity: 6 }]);
  });

  it("interleaves periods correctly: forecast-only, both, and projection-only", () => {
    const merged = mergeDemandProjections(
      [forecast("p1", 10), forecast("p2", 20)],
      [projection("p2", 5), projection("p3", 8)],
      ["p1", "p2", "p3"]
    );

    expect(merged.map((r) => [r.periodId, r.forecastQuantity])).toEqual([
      ["p1", 10],
      ["p2", 25],
      ["p3", 8]
    ]);
  });

  it("keeps rows for periods outside the sequence after the ordered ones, in input order", () => {
    const merged = mergeDemandProjections(
      [forecast("zz", 1), forecast("p2", 20), forecast("yy", 2)],
      [projection("p1", 5)],
      ["p1", "p2"]
    );

    expect(merged.map((r) => r.periodId)).toEqual(["p1", "p2", "zz", "yy"]);
  });
});
