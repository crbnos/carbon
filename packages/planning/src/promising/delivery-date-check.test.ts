// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  freeStockBeforeArrivalByWeek,
  freeStockByWeek,
  lastArrivalByWeek,
  type SupplyAndDemand,
  weekStarts
} from "./available-to-promise.ts";
import {
  buildDecisionInputs,
  type DeliveryDateLine,
  type DeliveryDecisionInput,
  decideDeliveryDate
} from "./delivery-date-check.ts";

// Today is Tuesday 2026-11-10; a 26-day lead time puts the fence on 2026-12-06.
const TODAY = "2026-11-10";
const FENCE = "2026-12-06";

function base(
  overrides: Partial<DeliveryDecisionInput> = {}
): DeliveryDecisionInput {
  return {
    key: "line",
    control: "Lead Time",
    methodType: "Pull from Inventory",
    todayIso: TODAY,
    promisedDate: "2026-11-17",
    quantity: 30,
    leadTimeDays: 26,
    canMake: true,
    ...overrides
  };
}

/** Free stock per week up to the fence, from on-hand and dated demand. */
function stock(onHand: number, demand: { date: string; quantity: number }[]) {
  const weeks = weekStarts(TODAY, FENCE, "Sunday");
  return {
    weeks,
    free: freeStockByWeek({
      onHand,
      supply: [],
      demand,
      weeks,
      todayIso: TODAY
    })
  };
}

/** Free stock per week with dated supply, and when each week's goods come. */
function stockWithSupply(
  onHand: number,
  supply: { date: string; quantity: number }[]
) {
  const weeks = weekStarts(TODAY, FENCE, "Sunday");
  const flows = { onHand, supply, demand: [], weeks, todayIso: TODAY };
  return {
    weeks,
    free: freeStockByWeek(flows),
    arrivals: lastArrivalByWeek(weeks, supply, TODAY),
    freeBeforeArrival: freeStockBeforeArrivalByWeek(flows)
  };
}

describe("decideDeliveryDate", () => {
  it("does not pass a promised date that is already gone, even with stock", () => {
    expect(
      decideDeliveryDate(
        base({
          control: "Stock",
          promisedDate: "2026-11-09",
          quantity: 5,
          stock: stock(100, [])
        })
      )
    ).toMatchObject({
      status: "Missed",
      constraint: "Stock",
      earliestDate: TODAY
    });
  });

  // The goods for the week of 22 Nov arrive on Thursday 26 Nov.
  it("misses a date in the goods' week that comes before they arrive", () => {
    expect(
      decideDeliveryDate(
        base({
          control: "Stock",
          promisedDate: "2026-11-24",
          stock: stockWithSupply(0, [{ date: "2026-11-26", quantity: 50 }])
        })
      )
    ).toMatchObject({
      status: "Missed",
      constraint: "Stock",
      earliestDate: "2026-11-26",
      freeQuantity: 0
    });
  });

  it("passes a date before the week's goods arrive when stock on hand covers it", () => {
    expect(
      decideDeliveryDate(
        base({
          control: "Stock",
          promisedDate: "2026-11-24",
          stock: stockWithSupply(40, [{ date: "2026-11-26", quantity: 50 }])
        })
      )
    ).toMatchObject({ status: "Met", constraint: "Stock", freeQuantity: 40 });
  });

  it("passes a date on the day the goods arrive", () => {
    expect(
      decideDeliveryDate(
        base({
          control: "Stock",
          promisedDate: "2026-11-26",
          stock: stockWithSupply(0, [{ date: "2026-11-26", quantity: 50 }])
        })
      )
    ).toMatchObject({ status: "Met", constraint: "Stock", freeQuantity: 50 });
  });
});

describe("buildDecisionInputs", () => {
  const LOCATION = "loc";
  const line = (
    key: string,
    promisedDate: string,
    quantity: number
  ): DeliveryDateLine => ({
    key,
    itemId: "BOLT",
    locationId: LOCATION,
    quantity,
    promisedDate,
    methodType: "Pull from Inventory",
    control: "Stock"
  });
  const build = (
    lines: DeliveryDateLine[],
    flows: SupplyAndDemand,
    extraDemand: { date: string; quantity: number }[] = []
  ) =>
    buildDecisionInputs({
      lines,
      todayByLocation: new Map([[LOCATION, TODAY]]),
      weekStartDay: "Sunday",
      leadTimes: new Map([["BOLT", { own: 26, cumulative: 26 }]]),
      canMake: new Set(),
      supplyAndDemand: new Map([[`BOLT:${LOCATION}`, flows]]),
      extraDemand: extraDemand.map((d) => ({
        ...d,
        itemId: "BOLT",
        locationId: LOCATION
      }))
    }).map(({ input }) => decideDeliveryDate(input));

  it("lets the earlier promise take the stock, so two lines of 60 cannot share 100", () => {
    const decisions = build(
      [line("later", "2026-11-18", 60), line("sooner", "2026-11-12", 60)],
      { onHand: 100, supply: [], demand: [] }
    );
    expect(decisions).toMatchObject([
      { key: "sooner", status: "Met" },
      { key: "later", status: "Missed", freeQuantity: 40 }
    ]);
  });
});
