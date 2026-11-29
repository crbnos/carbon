// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// Which rows an MRP run's planned-order write may touch: its own company's
// Planned rows at the locations it planned, and no row a person firmed while
// the write was running.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { Insertable } from "kysely";
import { afterEach, beforeEach, describe, expect } from "vitest";
import {
  readPlannedOrderSnapshot,
  writePlannedOrderDiff
} from "@packages/planning/src/mrp/planned-order-write";
import {
  type GeneratedPlannedOrder,
  plannedOrderNaturalKey
} from "@packages/planning/src/mrp/planned-orders";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import {
  connectLocalTestDatabase,
  databaseTest,
  hasLocalDatabase
} from "./fixtures/local-database";
import { type PlanningWeek, seedPlanningWeeks } from "./fixtures/planning";
import { backendPid, waitUntilBlocked } from "./fixtures/row-lock-race";

type PlannedOrderRow = Insertable<KyselyDatabase["plannedOrder"]>;

let f: Fixture;
let other: Fixture;
let week: PlanningWeek;
let removeWeeks: () => Promise<void>;

/**
 * A Planned Make order of 10 for the fixture's part and location, whichever
 * company it belongs to: two companies can hold the same id and natural key.
 */
const row = (
  key: string,
  overrides: Partial<PlannedOrderRow> = {}
): PlannedOrderRow => ({
  id: `${f.prefix}-${key}`,
  companyId: f.companyId,
  itemId: f.partId,
  locationId: f.locationId,
  planningSegmentId: "",
  orderType: "Make",
  status: "Planned",
  quantity: 10,
  dueDate: week.endDate,
  releaseDate: week.startDate,
  periodId: week.id,
  splitIndex: 0,
  createdBy: USER,
  ...overrides
});

const firm = { status: "Firm", firmedBy: USER } as const;

const seedRows = (...rows: PlannedOrderRow[]) =>
  seed(f, (trx) => trx.insertInto("plannedOrder").values(rows).execute());

/** What the run planned for `splitIndex` of the week: `quantity` pieces. */
function generated(
  splitIndex: number,
  quantity: number,
  locationId = f.locationId
): GeneratedPlannedOrder {
  const key = {
    itemId: f.partId,
    locationId,
    planningSegmentId: "",
    orderType: "Make" as const,
    periodId: week.id,
    splitIndex
  };
  return {
    ...key,
    naturalKey: plannedOrderNaturalKey(key),
    quantity,
    scrapQuantity: 0,
    dueDate: week.endDate,
    releaseDate: week.startDate,
    lowLevelCode: 0,
    supplierId: null,
    quantityTrace: {
      policyName: null,
      triggerValues: null,
      quantity,
      scrapQuantity: 0,
      explosionQuantity: quantity
    }
  };
}

/** The run's write, for the fixture's company. */
function write(
  orders: GeneratedPlannedOrder[],
  overrides: Partial<Parameters<typeof writePlannedOrderDiff>[1]> = {}
) {
  return f.db.transaction().execute((trx) =>
    writePlannedOrderDiff(trx, {
      companyId: f.companyId,
      userId: USER,
      locationIds: [f.locationId],
      generated: orders,
      heldPlannedOrderIds: [],
      updatedAt: "2291-01-01T00:00:00Z",
      ...overrides
    })
  );
}

/** A company's planned orders by split: id, status, quantity, last writer. */
async function ordersOf(companyId: string) {
  const rows = await f.db
    .selectFrom("plannedOrder")
    .select(["id", "status", "quantity", "updatedBy"])
    .where("companyId", "=", companyId)
    .orderBy("splitIndex")
    .orderBy("id")
    .execute();
  return rows.map((r) => [r.id, r.status, Number(r.quantity), r.updatedBy]);
}

describe.skipIf(!hasLocalDatabase)("writePlannedOrderDiff", () => {
  beforeEach(async () => {
    f = await alwaysPostFixture();
    other = await alwaysPostFixture();
    const seeded = await seedPlanningWeeks(f, 1, "2291-01-01");
    week = seeded.weeks[0]!;
    removeWeeks = seeded.cleanup;
  });

  afterEach(async () => {
    // the planned orders go with the period (ON DELETE CASCADE)
    await removeWeeks();
    await other.cleanup();
    await f.cleanup();
  });

  databaseTest(
    "updates, deletes, inserts and leaves alone the rows the diff names",
    async () => {
      await seedRows(
        row("same", { splitIndex: 0, updatedBy: null }),
        row("changed", { splitIndex: 1 }),
        row("gone", { splitIndex: 2 }),
        row("held", { splitIndex: 3 })
      );
      // "same" was stored by a run that wrote the trace, so write it first.
      await write([generated(0, 10), generated(1, 10)], {
        heldPlannedOrderIds: ["gone", "held"].map((k) => `${f.prefix}-${k}`)
      });
      await f.db
        .updateTable("plannedOrder")
        .set({ updatedBy: null })
        .where("companyId", "=", f.companyId)
        .execute();

      const idByKey = await write(
        [generated(0, 10), generated(1, 15), generated(4, 4)],
        { heldPlannedOrderIds: [`${f.prefix}-held`] }
      );

      const inserted = idByKey.get(generated(4, 4).naturalKey)!;
      expect(await ordersOf(f.companyId)).toEqual([
        [`${f.prefix}-same`, "Planned", 10, null],
        [`${f.prefix}-changed`, "Planned", 15, USER],
        [`${f.prefix}-held`, "Planned", 10, null],
        [inserted, "Planned", 4, null]
      ]);
      expect(idByKey).toEqual(
        new Map([
          [generated(0, 10).naturalKey, `${f.prefix}-same`],
          [generated(1, 15).naturalKey, `${f.prefix}-changed`],
          [generated(4, 4).naturalKey, inserted]
        ])
      );
    }
  );

  databaseTest(
    "never reads or writes another company's rows, even on the same ids and natural keys",
    async () => {
      await seedRows(
        row("updated", { splitIndex: 0 }),
        row("deleted", { splitIndex: 1 })
      );
      const twin = { companyId: other.companyId };
      await seedRows(
        row("updated", { ...twin, splitIndex: 0 }),
        row("deleted", { ...twin, splitIndex: 1 }),
        // on the key the run inserts: it must not be taken for the run's row
        row("theirs", { ...twin, splitIndex: 2 }),
        row("firmed", { ...twin, splitIndex: 3 })
      );
      // a change to their planned orders is no change to the run's own
      const snapshot = await readPlannedOrderSnapshot(f.db, f.companyId);
      await f.db
        .updateTable("plannedOrder")
        .set({ ...firm, updatedAt: "2291-01-01T00:00:00Z" })
        .where("companyId", "=", other.companyId)
        .where("id", "=", `${f.prefix}-firmed`)
        .execute();
      const theirs = await ordersOf(other.companyId);

      const idByKey = await write([generated(0, 15), generated(2, 4)], {
        snapshot
      });

      expect(await ordersOf(other.companyId)).toEqual(theirs);
      const inserted = idByKey.get(generated(2, 4).naturalKey)!;
      expect(inserted).not.toBe(`${f.prefix}-theirs`);
      expect(await ordersOf(f.companyId)).toEqual([
        [`${f.prefix}-updated`, "Planned", 15, USER],
        [inserted, "Planned", 4, null]
      ]);
    }
  );

  databaseTest(
    "diffs only the locations the run planned, and writes nothing without one",
    async () => {
      const elsewhere = row("elsewhere", {
        locationId: f.otherLocationId,
        splitIndex: 1
      });
      await seedRows(row("own"), elsewhere);

      await write([], { locationIds: [] });
      expect((await ordersOf(f.companyId)).map(([id]) => id)).toEqual([
        `${f.prefix}-own`,
        elsewhere.id
      ]);

      await write([generated(5, 3, f.otherLocationId)]);
      expect(await ordersOf(f.companyId)).toEqual([
        [elsewhere.id, "Planned", 10, null]
      ]);
    }
  );

  databaseTest(
    "never touches a Firm or Converted row, even on the natural key it plans",
    async () => {
      const jobId = `${f.prefix}-job`;
      await seed(f, (trx) =>
        trx
          .insertInto("job")
          .values({
            id: jobId,
            jobId: "J-CONVERTED",
            itemId: f.partId,
            quantity: 10,
            unitOfMeasureCode: "EA",
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute()
      );
      await seedRows(
        row("firm", { ...firm, splitIndex: 0, quantity: 99 }),
        row("converted", { status: "Converted", jobId, splitIndex: 1 })
      );

      const idByKey = await write([generated(0, 15)]);

      const inserted = idByKey.get(generated(0, 15).naturalKey)!;
      expect((await ordersOf(f.companyId)).sort()).toEqual(
        [
          [`${f.prefix}-firm`, "Firm", 99, null],
          [`${f.prefix}-converted`, "Converted", 10, null],
          [inserted, "Planned", 15, null]
        ].sort()
      );
    }
  );

  // A firm that does not take the planning lock (a direct write) can commit
  // between the write's read and its UPDATE or DELETE.
  for (const [name, orders] of [
    ["update", () => [generated(0, 15)]],
    ["delete", () => []]
  ] as const) {
    databaseTest(
      `its ${name} leaves a row firmed after the read as the person left it`,
      async () => {
        await seedRows(row("raced"));
        const person: Kysely<KyselyDatabase> = await connectLocalTestDatabase();
        const monitor = await connectLocalTestDatabase();
        try {
          const runPid = await backendPid(f.db);
          const personPid = await backendPid(person);
          let writing: Promise<unknown> | undefined;
          await person.transaction().execute(async (trx) => {
            await trx
              .updateTable("plannedOrder")
              .set(firm)
              .where("companyId", "=", f.companyId)
              .execute();
            let done = false;
            writing = write(orders()).finally(() => {
              done = true;
            });
            void writing.catch(() => {});
            await waitUntilBlocked(monitor, personPid, runPid, () => done);
            expect(done).toBe(false);
          });
          await writing;

          expect(await ordersOf(f.companyId)).toEqual([
            [`${f.prefix}-raced`, "Firm", 10, null]
          ]);
        } finally {
          await person.destroy();
          await monitor.destroy();
        }
      }
    );
  }
});
