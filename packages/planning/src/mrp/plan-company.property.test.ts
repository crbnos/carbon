// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Laws of the MRP core that hold for any company. Each test plans a generated
// company twice, once with a change that must not matter, and compares the two
// plans. The seed is fixed, so a run repeats; raise RUNS to search further.

import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { type PlanCompanyInputs, planCompany } from "./plan-company";
import { addDays } from "./row-sizing";

const RUNS = 300;

// Each property runs hundreds of cases. A CI runner busy with every package's
// tests runs them about 30 times slower than a laptop, past the 5s default.
vi.setConfig({ testTimeout: 30_000 });
const TODAY = "2026-10-07";
const WEEKS = 6;
const ITEMS = 6;
const LOCATION = "loc";

const holds = <T>(arb: fc.Arbitrary<T>, law: (value: T) => void) =>
  fc.assert(
    fc.property(arb, (value) => {
      law(value);
    }),
    { seed: 1, numRuns: RUNS }
  );

const itemIndex = fc.nat(ITEMS - 1);
const quantity = fc.integer({ min: 1, max: 40 });
const dayOffset = fc.integer({ min: -10, max: WEEKS * 7 });

const companyShape = fc.record({
  systems: fc.array(fc.constantFrom("Make", "Make", "Buy", "Buy and Make"), {
    minLength: ITEMS,
    maxLength: ITEMS
  }),
  leadTimes: fc.array(fc.constantFrom<number>(0, 3, 7, 14), {
    minLength: ITEMS,
    maxLength: ITEMS
  }),
  onHand: fc.array(fc.nat(20), { minLength: ITEMS, maxLength: ITEMS }),
  // a parent names only later items, so the BOM has no cycle
  bom: fc.array(
    fc.record({
      parent: itemIndex,
      child: itemIndex,
      quantity: fc.integer({ min: 1, max: 4 }),
      methodType: fc.constantFrom("Pull from Inventory", "Make to Order")
    }),
    { maxLength: 8 }
  ),
  sales: fc.array(fc.record({ item: itemIndex, quantity, day: dayOffset }), {
    minLength: 1,
    maxLength: 6
  }),
  jobs: fc.array(fc.record({ item: itemIndex, quantity, day: dayOffset }), {
    maxLength: 3
  }),
  forecast: fc.array(
    fc.record({
      item: itemIndex,
      quantity,
      week: fc.nat(WEEKS - 1)
    }),
    { maxLength: 4 }
  )
});
type Shape = typeof companyShape extends fc.Arbitrary<infer T> ? T : never;

function company(
  shape: Shape,
  idOf: (index: number) => string = (index) => `item${index}`
): PlanCompanyInputs {
  const weekStart = "2026-10-04";
  const ids = Array.from({ length: ITEMS }, (_, index) => idOf(index));
  const line = { locationId: LOCATION, planningSegmentId: "" };
  return {
    companyId: "company",
    userId: "user",
    today: TODAY,
    periods: Array.from({ length: WEEKS }, (_, week) => ({
      id: `week${week}`,
      startDate: addDays(weekStart, week * 7),
      endDate: addDays(weekStart, week * 7 + 6)
    })),
    locationIds: [LOCATION],
    consumptionWindow: { backwardPeriods: 2, forwardPeriods: 1 },
    salesOrderLines: shape.sales.map((sale, index) => ({
      ...line,
      id: `sale${index}`,
      itemId: ids[sale.item]!,
      promisedDate: addDays(TODAY, sale.day),
      quantityToConsume: sale.quantity,
      quantityToSend: sale.quantity
    })),
    jobMaterialLines: [],
    productionLines: shape.jobs.map((job) => ({
      ...line,
      itemId: ids[job.item]!,
      quantityToReceive: job.quantity,
      dueDate: addDays(TODAY, job.day),
      deadlineType: "Hard Deadline"
    })),
    purchaseOrderLines: [],
    demandProjections: shape.forecast.map((row, index) => ({
      id: `forecast${index}`,
      itemId: ids[row.item]!,
      locationId: LOCATION,
      periodId: `week${row.week}`,
      forecastQuantity: row.quantity
    })),
    items: ids.map((id, index) => ({
      id,
      replenishmentSystem: shape.systems[index]!
    })),
    replenishments: ids.map((itemId, index) => ({
      itemId,
      leadTime: shape.leadTimes[index]!
    })),
    supersessions: [],
    onHand: ids.map((itemId, index) => ({
      itemId,
      locationId: LOCATION,
      quantityOnHand: shape.onHand[index]!
    })),
    activeMethods: ids.map((itemId) => ({ id: `method:${itemId}`, itemId })),
    materials: shape.bom
      .filter((row) => row.parent < row.child)
      .map((row, index) => ({
        id: `material${index}`,
        makeMethodId: `method:${ids[row.parent]}`,
        materialMakeMethodId: null,
        itemId: ids[row.child]!,
        quantity: row.quantity,
        methodType: row.methodType as "Make to Order"
      })),
    existingDemandActuals: [],
    existingSupplyActuals: []
  };
}

/** What MRP stores, whatever order it found the rows in. */
function planOf(inputs: PlanCompanyInputs) {
  const outputs = planCompany(inputs);
  const sorted = (rows: object[]) =>
    rows.map((row) => JSON.stringify(row)).sort();
  return {
    forecasts: sorted(outputs.demandForecastUpserts),
    sources: sorted(outputs.demandForecastSourceInserts),
    demand: sorted(outputs.demandActualUpserts),
    supply: sorted(outputs.supplyActualUpserts),
    consumption: sorted(outputs.consumptionUpdates)
  };
}

describe("for any company, MRP", () => {
  it("ignores a BOM line with no quantity", () => {
    holds(fc.tuple(companyShape, itemIndex, itemIndex), ([shape, a, b]) => {
      const inputs = company(shape);
      const empty = {
        id: "empty",
        makeMethodId: `method:item${Math.min(a, b)}`,
        materialMakeMethodId: null,
        itemId: `item${Math.max(a, b)}`,
        quantity: 0,
        methodType: "Pull from Inventory" as const
      };
      expect(
        planOf({ ...inputs, materials: [...inputs.materials, empty] })
      ).toEqual(planOf(inputs));
    });
  });

  it("plans the same whatever characters the item ids hold", () => {
    holds(companyShape, (shape) => {
      const plain = JSON.stringify(planOf(company(shape)));
      const hyphenated = JSON.stringify(
        planOf(company(shape, (index) => `a-1-${index}-week0`))
      );
      expect(hyphenated.replace(/a-1-(\d)-week0/g, "item$1")).toBe(plain);
    });
  });

  // Only these sources can hold a row with no location: the schema gives
  // every other one a location.
  it("ignores demand and supply with no location", () => {
    holds(fc.tuple(companyShape, itemIndex), ([shape, item]) => {
      const inputs = company(shape);
      const itemId = `item${item}`;
      const nowhere = { locationId: null, planningSegmentId: "" };
      expect(
        planOf({
          ...inputs,
          salesOrderLines: [
            ...inputs.salesOrderLines,
            ...inputs.salesOrderLines.map((row) => ({ ...row, ...nowhere }))
          ],
          purchaseOrderLines: [
            {
              ...nowhere,
              id: "po-line-nowhere",
              itemId,
              quantityToReceive: 5,
              dueDate: TODAY,
              promisedDate: null,
              orderDate: null,
              leadTime: 7
            }
          ],
          projectMaterialLines: [
            {
              ...nowhere,
              id: "plan-line-nowhere",
              itemId,
              quantity: 5,
              requiredDate: TODAY
            }
          ],
          onHand: [
            ...inputs.onHand,
            { itemId, locationId: null, quantityOnHand: 50 }
          ]
        })
      ).toEqual(planOf(inputs));
    });
  });

  it("plans a Buy and Make item as a bought one", () => {
    holds(companyShape, (shape) => {
      const bought = shape.systems.map((system) =>
        system === "Buy and Make" ? "Buy" : system
      );
      expect(planOf(company(shape))).toEqual(
        planOf(company({ ...shape, systems: bought }))
      );
    });
  });

  it("dates a component by its parent's lead time, never its own", () => {
    holds(companyShape, (shape) => {
      const leadTimes = shape.leadTimes.map((days, index) =>
        shape.systems[index] === "Make" ? days : days + 21
      );
      expect(planOf(company({ ...shape, leadTimes }))).toEqual(
        planOf(company(shape))
      );
    });
  });

  it("plans the same whatever order the rows are read in", () => {
    holds(companyShape, (shape) => {
      const inputs = company(shape);
      expect(
        planOf({
          ...inputs,
          salesOrderLines: [...inputs.salesOrderLines].reverse(),
          productionLines: [...inputs.productionLines].reverse(),
          materials: [...inputs.materials].reverse(),
          onHand: [...inputs.onHand].reverse()
        })
      ).toEqual(planOf(inputs));
    });
  });

  it("writes each forecast and actual row once, at a real location", () => {
    holds(companyShape, (shape) => {
      const outputs = planCompany(company(shape));
      for (const rows of [
        outputs.demandForecastUpserts,
        outputs.demandActualUpserts,
        outputs.supplyActualUpserts
      ]) {
        const keys = rows.map((row) =>
          [
            row.itemId,
            row.locationId,
            row.periodId,
            "sourceType" in row ? row.sourceType : ""
          ].join("|")
        );
        expect(new Set(keys).size).toBe(keys.length);
        expect(rows.every((row) => row.locationId === LOCATION)).toBe(true);
      }
    });
  });

  it("plans around a BOM that contains itself, and names the items", () => {
    holds(companyShape, (shape) => {
      const inputs = company(shape);
      const loop = [
        ["item0", "item1"],
        ["item1", "item0"]
      ].map(([parent, child], index) => ({
        id: `loop${index}`,
        makeMethodId: `method:${parent}`,
        materialMakeMethodId: null,
        itemId: child!,
        quantity: 1,
        methodType: "Pull from Inventory" as const
      }));
      expect(
        planCompany({ ...inputs, materials: [...inputs.materials, ...loop] })
          .cycleItemIds
      ).toEqual(expect.arrayContaining(["item0", "item1"]));
    });
  });

  it("leaves no demand on an item its successor replaced", () => {
    holds(companyShape, (shape) => {
      const outputs = planCompany({
        ...company(shape),
        supersessions: [
          {
            itemId: "item2",
            supersessionMode: "Prefer New",
            successorItemId: "item3",
            successorEffectivityDate: TODAY,
            conversionFactor: 1
          }
        ]
      });
      expect(
        [
          ...outputs.demandActualUpserts,
          ...outputs.demandForecastUpserts
        ].filter((row) => row.itemId === "item2")
      ).toEqual([]);
    });
  });

  it("consumes no more of a forecast than was forecast", () => {
    holds(companyShape, (shape) => {
      const inputs = company(shape);
      const forecast = (itemId: string, periodId: string) =>
        inputs.demandProjections
          .filter((row) => row.itemId === itemId && row.periodId === periodId)
          .reduce((sum, row) => sum + row.forecastQuantity, 0);
      for (const row of planCompany(inputs).consumptionUpdates) {
        expect(row.consumedQuantity).toBeGreaterThanOrEqual(0);
        expect(row.consumedQuantity).toBeLessThanOrEqual(
          forecast(row.itemId, row.periodId)
        );
      }
    });
  });
});
