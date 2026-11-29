// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The planned-order write of an MRP run, in a company of its own.

import { expect } from "vitest";
import {
  assertPlannedOrdersUnchanged,
  PlannedOrdersChangedError,
  readPlannedOrderSnapshot,
  writePlannedOrderDiff
} from "@packages/planning/src/mrp/planned-order-write";
import {
  type GeneratedPlannedOrder,
  plannedOrderNaturalKey
} from "@packages/planning/src/mrp/planned-orders";
import { alwaysPostFixture, type Fixture, USER } from "./fixtures/always-post";
import { databaseTest } from "./fixtures/local-database";
import {
  type PlanningWeek,
  seedPlannedOrder,
  seedPlanningWeeks
} from "./fixtures/planning";

/** A run's company with three planned orders of one week: two Planned (split
 *  0 and 1) and one Firm (split 2). The run generates split 0 as 15 and a new
 *  split 3 of 4. */
async function plannedRun(
  fn: (f: Fixture, run: ReturnType<typeof runOf>) => Promise<void>
) {
  const f = await alwaysPostFixture();
  try {
    const { weeks, cleanup } = await seedPlanningWeeks(f, 1, "2289-01-01");
    const week = weeks[0]!;
    try {
      await seedPlannedOrder(f, { key: "kept", week, splitIndex: 0 });
      await seedPlannedOrder(f, { key: "unmatched", week, splitIndex: 1 });
      await seedPlannedOrder(f, {
        key: "firm",
        week,
        splitIndex: 2,
        status: "Firm"
      });
      await fn(f, runOf(f, week));
    } finally {
      await cleanup();
    }
  } finally {
    await f.cleanup();
  }
}

function runOf(f: Fixture, week: PlanningWeek) {
  const generated = (
    splitIndex: number,
    quantity: number
  ): GeneratedPlannedOrder => {
    const order = {
      itemId: f.partId,
      locationId: f.locationId,
      planningSegmentId: "",
      orderType: "Make" as const,
      quantity,
      scrapQuantity: 0,
      dueDate: "2289-01-08",
      releaseDate: "2289-01-01",
      periodId: week.id,
      splitIndex,
      lowLevelCode: 0,
      supplierId: null,
      quantityTrace: {
        policyName: "Demand-Based Reorder" as const,
        triggerValues: null,
        quantity,
        scrapQuantity: 0,
        explosionQuantity: quantity
      }
    };
    return { ...order, naturalKey: plannedOrderNaturalKey(order) };
  };
  return {
    write: (trx: Parameters<typeof writePlannedOrderDiff>[0]) =>
      writePlannedOrderDiff(trx, {
        companyId: f.companyId,
        userId: USER,
        locationIds: [f.locationId],
        generated: [generated(0, 15), generated(3, 4)],
        heldPlannedOrderIds: [],
        updatedAt: "2289-01-01T00:00:00Z"
      })
  };
}

databaseTest(
  "a run updates, deletes and inserts Planned orders, and leaves a Firm one",
  () =>
    plannedRun(async (f, { write }) => {
      await f.db.transaction().execute(write);

      const stored = await f.db
        .selectFrom("plannedOrder")
        .select(["id", "status", "quantity", "splitIndex"])
        .where("companyId", "=", f.companyId)
        .orderBy("splitIndex")
        .execute();
      expect(stored).toEqual([
        {
          id: `${f.prefix}-planned-kept`,
          status: "Planned",
          quantity: 15,
          splitIndex: 0
        },
        {
          id: `${f.prefix}-planned-firm`,
          status: "Firm",
          quantity: 10,
          splitIndex: 2
        },
        {
          id: expect.any(String),
          status: "Planned",
          quantity: 4,
          splitIndex: 3
        }
      ]);
    })
);

// The worklist write checks the planned orders against what the run's
// Phase-7 write committed: its own update, insert and delete are no
// change, a person's Cancel after the commit is.
databaseTest(
  "reads a post-write snapshot that sees the run's own write as unchanged",
  () =>
    plannedRun(async (f, { write }) => {
      const snapshot = await f.db.transaction().execute(async (trx) => {
        await write(trx);
        return readPlannedOrderSnapshot(trx, f.companyId);
      });
      expect(snapshot.rows.map((row) => row.status).sort()).toEqual([
        "Firm",
        "Planned",
        "Planned"
      ]);

      const check = () =>
        f.db
          .transaction()
          .execute((trx) =>
            assertPlannedOrdersUnchanged(trx, f.companyId, snapshot)
          );
      await expect(check()).resolves.toBeUndefined();

      await f.db
        .deleteFrom("plannedOrder")
        .where("companyId", "=", f.companyId)
        .where("id", "=", `${f.prefix}-planned-kept`)
        .execute();
      await expect(check()).rejects.toBeInstanceOf(PlannedOrdersChangedError);
    })
);
