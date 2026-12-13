// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The planning lists sort by the SQL calculate_quantity_to_order; MRP sizes
// its orders with computePlanningOrders. Both must order the same quantity.

import {
  computePlanningOrders,
  type PlanningSizingParams
} from "@carbon/utils/planning-sizing";
import { type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

type Case = {
  policy: string;
  projections: number[];
} & Partial<PlanningSizingParams>;

const paramsOf = ({
  policy: _policy,
  projections: _projections,
  ...overrides
}: Case): PlanningSizingParams => ({
  reorderPoint: 0,
  reorderQuantity: 0,
  minimumOrderQuantity: 0,
  maximumOrderQuantity: 0,
  orderMultiple: 0,
  lotSize: 0,
  maximumInventoryQuantity: 0,
  demandAccumulationPeriod: 1,
  demandAccumulationSafetyStock: 0,
  leadTime: 7,
  ...overrides
});

/** Worked by hand from the policy's rules. */
const WORKED: [Case, number][] = [
  // window 1 ends 5 short of 10; window 2 then 2 short of it
  [
    {
      policy: "Demand-Based Reorder",
      projections: [8, 5, 12, 3],
      demandAccumulationPeriod: 2,
      demandAccumulationSafetyStock: 10
    },
    7
  ],
  // the stored period may be 0: one week at least
  [
    {
      policy: "Demand-Based Reorder",
      projections: [-4, -9],
      demandAccumulationPeriod: 0
    },
    9
  ],
  // 4 + 4 covers the reorder point
  [
    {
      policy: "Fixed Reorder Quantity",
      projections: [3],
      reorderPoint: 10,
      reorderQuantity: 4
    },
    8
  ],
  // ten orders of 1 in one week: more than its five working days
  [
    {
      policy: "Fixed Reorder Quantity",
      projections: [0],
      reorderPoint: 10,
      reorderQuantity: 1
    },
    10
  ],
  // fifteen orders of 1 fill to the maximum, past the reorder point
  [
    {
      policy: "Maximum Quantity",
      projections: [0],
      reorderPoint: 10,
      maximumInventoryQuantity: 15,
      maximumOrderQuantity: 1
    },
    15
  ],
  // 18 to the maximum, rounded up to a multiple of 5
  [
    {
      policy: "Maximum Quantity",
      projections: [2],
      reorderPoint: 5,
      reorderQuantity: 1,
      maximumInventoryQuantity: 20,
      orderMultiple: 5
    },
    20
  ],
  // a maximum below the reorder point fills to the reorder point
  [
    {
      policy: "Maximum Quantity",
      projections: [2],
      reorderPoint: 10,
      maximumInventoryQuantity: 6
    },
    8
  ],
  [{ policy: "Manual Reorder", projections: [-50], reorderPoint: 10 }, 0]
];

/** Every combination of the rules that clamp or repeat an order. */
const COMBINED: Case[] = [
  "Demand-Based Reorder",
  "Fixed Reorder Quantity",
  "Maximum Quantity"
].flatMap((policy) =>
  [[], [12], [-30, 4, -8], [60, 20, -5, -5, -90, 10]].flatMap((projections) =>
    [0, 10].flatMap((minimumOrderQuantity) =>
      [0, 25].flatMap((maximumOrderQuantity) =>
        [0, 1, 4].flatMap((orderMultiple) =>
          [0, 15].flatMap((lotSize) =>
            [0, 6].flatMap((reorderQuantity) =>
              [1, 2].map((demandAccumulationPeriod) => ({
                policy,
                projections,
                minimumOrderQuantity,
                maximumOrderQuantity,
                orderMultiple,
                lotSize,
                reorderQuantity,
                demandAccumulationPeriod,
                demandAccumulationSafetyStock: 5,
                reorderPoint: 8,
                maximumInventoryQuantity: 40
              }))
            )
          )
        )
      )
    )
  )
);

function sizedByMrp(c: Case): number {
  return computePlanningOrders({
    reorderingPolicy: c.policy,
    periods: c.projections.map((_, week) => ({
      id: `week-${week}`,
      startDate: "2026-10-05"
    })),
    projections: c.projections,
    todayDate: "2026-09-11",
    params: paramsOf(c)
  }).reduce((total, order) => total + order.quantity, 0);
}

async function sizedBySql(db: Db, cases: Case[]): Promise<number[]> {
  const { rows } = await sql<{ quantity: number }>`
      SELECT calculate_quantity_to_order(
        (c->>'policy')::"itemReorderingPolicy",
        (p->>'reorderPoint')::integer,
        (p->>'reorderQuantity')::integer,
        (p->>'minimumOrderQuantity')::integer,
        (p->>'maximumOrderQuantity')::integer,
        (p->>'orderMultiple')::integer,
        (p->>'lotSize')::integer,
        (p->>'maximumInventoryQuantity')::numeric,
        (p->>'demandAccumulationPeriod')::integer,
        (p->>'demandAccumulationSafetyStock')::numeric,
        ARRAY(SELECT jsonb_array_elements_text(c->'projections')::numeric)
      ) AS "quantity"
      FROM jsonb_array_elements(${JSON.stringify(
        cases.map((c) => ({ ...c, params: paramsOf(c) }))
      )}::jsonb) WITH ORDINALITY AS t(c, n)
      CROSS JOIN LATERAL (SELECT c->'params') AS params(p)
      ORDER BY n`.execute(db);
  return rows.map((row) => Number(row.quantity));
}

test("SQL and MRP order the worked quantities", async ({ db }) => {
  const cases = WORKED.map(([c]) => c);
  const expected = WORKED.map(([, quantity]) => quantity);
  expect(await sizedBySql(db, cases)).toEqual(expected);
  expect(cases.map(sizedByMrp)).toEqual(expected);
});

test("SQL and MRP order the same quantity for every combination of rules", async ({
  db
}) => {
  const quantities = await sizedBySql(db, COMBINED);
  expect(quantities).toHaveLength(COMBINED.length);
  // a difference prints the rules it happens for
  expect(
    COMBINED.flatMap((c, i) =>
      quantities[i] === sizedByMrp(c)
        ? []
        : [{ ...c, sql: quantities[i], mrp: sizedByMrp(c) }]
    )
  ).toEqual([]);
});
