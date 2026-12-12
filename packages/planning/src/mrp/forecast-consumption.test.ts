// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  actualConsumesForecast,
  consumeForecast
} from "./forecast-consumption";

const WINDOW = { backwardPeriods: 4, forwardPeriods: 1 };

describe("consumeForecast", () => {
  it("reaches forward when no backward forecast exists", () => {
    const { consumedByPeriod } = consumeForecast({
      forecast: new Map([[2, 10]]),
      actuals: new Map([[1, 10]]),
      window: WINDOW
    });
    expect(consumedByPeriod.get(2)).toBe(10);
  });

  it("lets earlier actuals claim forecast first", () => {
    const { consumedByPeriod, remainderByPeriod } = consumeForecast({
      forecast: new Map([[2, 10]]),
      actuals: new Map([
        [1, 8],
        [3, 8]
      ]),
      window: { backwardPeriods: 1, forwardPeriods: 1 }
    });
    // Period 1's actual reaches forward and takes 8; period 3's actual takes the last 2.
    expect(consumedByPeriod.get(2)).toBe(10);
    expect(remainderByPeriod.get(2)).toBe(0);
  });

  it("does not mutate its inputs and clamps negative forecast to 0", () => {
    const forecast = new Map([
      [2, -5],
      [3, 10]
    ]);
    const actuals = new Map([[3, 4]]);
    const { remainderByPeriod } = consumeForecast({
      forecast,
      actuals,
      window: WINDOW
    });
    expect(remainderByPeriod.get(2)).toBe(0);
    expect(remainderByPeriod.get(3)).toBe(6);
    expect(forecast.get(2)).toBe(-5);
    expect(actuals.get(3)).toBe(4);
  });
});

// An overdue order was bucketed into the first period and consumed its
// forecast: a late order for 80 against a forecast of 100 left 20 planned for
// this week's predicted customers instead of 100.
describe("actualConsumesForecast", () => {
  const weekStart = parseDate("2026-10-05");

  it("does not consume for backlog dated before the first period", () => {
    expect(actualConsumesForecast(parseDate("2026-09-14"), weekStart)).toBe(
      false
    );
    expect(actualConsumesForecast(parseDate("2026-10-04"), weekStart)).toBe(
      false
    );
  });

  it("consumes from the first period's start on, even before today", () => {
    expect(actualConsumesForecast(parseDate("2026-10-05"), weekStart)).toBe(
      true
    );
    expect(actualConsumesForecast(parseDate("2026-11-30"), weekStart)).toBe(
      true
    );
  });
});
