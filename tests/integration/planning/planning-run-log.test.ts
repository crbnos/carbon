// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The MRP run log: one `planningRun` row per run, for every outcome, and
// never more than the newest PLANNING_RUN_RETENTION rows per company.

import type { KyselyDatabase } from "@carbon/database/client";
import { lockCompanyPlanning } from "@carbon/database/planning-lock";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import type { PlannedOrderChange } from "@packages/planning/src/mrp/planned-order-write";
import type { PlanningActionChange } from "@packages/planning/src/mrp/planning-action-write";
import {
  PLANNING_RUN_CHANGE_LIMIT,
  PLANNING_RUN_RETENTION,
  type PlanningRunRow,
  writePlanningRun,
  ZERO_PLANNING_RUN_COUNTS
} from "@packages/planning/src/mrp/planning-run-log";
import { type Company, USER } from "@tests/helpers/company";
import {
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { describe } from "vitest";

const run = (
  client: Parameters<typeof runMrp>[0],
  company: Company,
  db: Kysely<KyselyDatabase>
) =>
  runMrp(client, db, {
    type: "company",
    id: company.companyId,
    companyId: company.companyId,
    userId: USER,
    trigger: "Manual",
    triggerReason: "test run"
  });

async function rowsOf(db: Kysely<KyselyDatabase>, companyId: string) {
  return db
    .selectFrom("planningRun")
    .select([
      "id",
      "trigger",
      "triggerReason",
      "status",
      "itemCount",
      "plannedOrdersCreated",
      "plannedOrdersUpdated",
      "plannedOrdersDeleted",
      "planningActionsCreated",
      "planningActionsUpdated",
      "planningActionsDeleted",
      "openActionCount",
      "errorMessage",
      "createdBy",
      sql<boolean>`"completedAt" >= "startedAt"`.as("ordered")
    ])
    .where("companyId", "=", companyId)
    .orderBy("startedAt")
    .execute();
}

/** A Skipped row to write, with `changes` as its planned-order changes. */
const skippedRow = (
  company: Company,
  startedAt: string,
  plannedOrderChanges: PlannedOrderChange[] = [],
  planningActionChanges: PlanningActionChange[] = []
): PlanningRunRow => ({
  companyId: company.companyId,
  createdBy: USER,
  trigger: "Manual",
  triggerReason: null,
  status: "Skipped",
  startedAt,
  errorMessage: null,
  openActionCount: null,
  plannedOrderChanges,
  planningActionChanges,
  ...ZERO_PLANNING_RUN_COUNTS
});

const createdOrder = (
  company: Company,
  plannedOrderId: string
): PlannedOrderChange => ({
  change: "Created",
  plannedOrderId,
  itemId: company.partId,
  locationId: company.locationId,
  planningSegmentId: "",
  orderType: "Make",
  quantity: 5,
  scrapQuantity: 0,
  dueDate: "2290-01-08",
  releaseDate: "2290-01-01",
  supplierId: null,
  previousQuantity: null,
  previousScrapQuantity: null,
  previousDueDate: null,
  previousReleaseDate: null,
  previousSupplierId: null
});

const changesOf = (db: Kysely<KyselyDatabase>, companyId: string) =>
  db
    .selectFrom("planningRunChange")
    .select(["planningRunId", "plannedOrderId", "change", "quantity"])
    .where("companyId", "=", companyId)
    .orderBy("plannedOrderId")
    .execute();

const ZERO_COUNTERS = {
  itemCount: 0,
  plannedOrdersCreated: 0,
  plannedOrdersUpdated: 0,
  plannedOrdersDeleted: 0,
  planningActionsCreated: 0,
  planningActionsUpdated: 0,
  planningActionsDeleted: 0,
  openActionCount: null
};

describe("the MRP run log", () => {
  test("a run writes one Succeeded row with its trigger and reason", async ({
    client,
    company,
    db
  }) => {
    const result = await run(client, company, db);
    expect(result).toEqual({ success: true, skipped: false });

    const rows = await rowsOf(db, company.companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "Succeeded",
      trigger: "Manual",
      triggerReason: "test run",
      createdBy: USER,
      errorMessage: null,
      ordered: true
    });
    const open = await db
      .selectFrom("planningAction")
      .select(db.fn.countAll<string>().as("count"))
      .where("companyId", "=", company.companyId)
      .where("status", "=", "Open")
      .executeTakeFirstOrThrow();
    expect(rows[0]?.openActionCount).toBe(Number(open.count));
  });

  // Newest read wins: a run that started before the last saved one saves
  // nothing, and the log says so instead of staying silent.
  test("a run that started before the last saved run writes a Skipped row", async ({
    client,
    company,
    db
  }) => {
    const updated = await db
      .updateTable("companySettings")
      .set({ lastMrpRunStartedAt: sql`now() + interval '1 day'` })
      .where("id", "=", company.companyId)
      .executeTakeFirst();
    expect(updated.numUpdatedRows).toBe(1n);

    const result = await run(client, company, db);
    expect(result.skipped).toBe(true);

    const rows = await rowsOf(db, company.companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "Skipped", ...ZERO_COUNTERS });
  });

  // The plan's own transaction fails part-way: a person holds the company's
  // planning lock and the run's lock wait times out, which the database
  // client reports as contention. The row keeps that text, then the caller
  // gets the error as before.
  test("a run that throws writes a Failed row with the error and rethrows", async ({
    client,
    company,
    connect
  }) => {
    // the run's own connection, so the timeout applies to it alone
    const db = await connect();
    const holder = await connect();
    await sql`SET lock_timeout = '500ms'`.execute(db);
    try {
      await holder.transaction().execute(async (trx) => {
        await lockCompanyPlanning(trx, company.companyId);
        await expect(run(client, company, db)).rejects.toThrow(
          /Another change was saved at the same time/
        );
      });
    } finally {
      await sql`SET lock_timeout = '0'`.execute(db);
    }

    const rows = await rowsOf(db, company.companyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "Failed", ...ZERO_COUNTERS });
    expect(rows[0]?.errorMessage).toContain(
      "Another change was saved at the same time"
    );
  });

  // The run deletes a planned order no longer needed, and the foreign key
  // deletes the change action on it in the plan's transaction: the
  // worklist's diff never sees that action, so the log takes it from the
  // planned-order write.
  test("a run logs the actions its deleted planned orders took with them", async ({
    client,
    company,
    db
  }) => {
    const [week] = await seedPlanningWeeks({ db }, 1, "2290-03-05");
    const plannedOrderId = await seedPlannedOrder(company, {
      key: "dropped",
      week: week!
    });
    const cancel = await seedPlanningAction(company, {
      key: "cancel",
      type: "Cancel",
      periodId: week!.id,
      plannedOrderId
    });

    await run(client, company, db);

    const [row] = await rowsOf(db, company.companyId);
    expect(row).toMatchObject({
      status: "Succeeded",
      plannedOrdersDeleted: 1,
      planningActionsDeleted: 1
    });
    const logged = await db
      .selectFrom("planningRunActionChange")
      .select(["planningActionId", "change", "type", "plannedOrderId"])
      .where("companyId", "=", company.companyId)
      .execute();
    expect(logged).toEqual([
      {
        planningActionId: cancel,
        change: "Deleted",
        type: "Cancel",
        plannedOrderId
      }
    ]);
  });

  test("the write keeps the newest rows of the company and drops the oldest", async ({
    company,
    db
  }) => {
    const base = "2290-01-01T00:00:00Z";
    await db
      .insertInto("planningRun")
      .values(
        Array.from({ length: PLANNING_RUN_RETENTION }, (_, i) => ({
          id: `${company.prefix}-run-${String(i).padStart(3, "0")}`,
          companyId: company.companyId,
          trigger: "Cron" as const,
          status: "Succeeded" as const,
          startedAt: sql`${base}::timestamptz + make_interval(mins => ${i})`,
          completedAt: sql`${base}::timestamptz + make_interval(mins => ${i}, secs => 1)`,
          createdBy: USER
        }))
      )
      .execute();

    // the oldest run's change goes with it
    await db
      .insertInto("planningRunChange")
      .values({
        ...createdOrder(company, "order-of-run-000"),
        companyId: company.companyId,
        planningRunId: `${company.prefix}-run-000`,
        createdBy: USER
      })
      .execute();

    await writePlanningRun(db, skippedRow(company, "2290-02-01T00:00:00Z"));

    const ids = (await rowsOf(db, company.companyId)).map((r) => r.id);
    expect(ids).toHaveLength(PLANNING_RUN_RETENTION);
    expect(ids[0]).toBe(`${company.prefix}-run-001`);
    expect(ids).not.toContain(`${company.prefix}-run-000`);
    expect(await changesOf(db, company.companyId)).toEqual([]);
  });

  // Each write inserts, then prunes what it sees: without the company's log
  // lock, two writes at once each see PLANNING_RUN_RETENTION rows and leave
  // one more between them.
  test("two log writes at once still keep the newest PLANNING_RUN_RETENTION rows", async ({
    company,
    db,
    connect
  }) => {
    const base = "2290-01-01T00:00:00Z";
    await db
      .insertInto("planningRun")
      .values(
        Array.from({ length: PLANNING_RUN_RETENTION - 1 }, (_, i) => ({
          id: `${company.prefix}-run-${String(i).padStart(3, "0")}`,
          companyId: company.companyId,
          trigger: "Cron" as const,
          status: "Succeeded" as const,
          startedAt: sql`${base}::timestamptz + make_interval(mins => ${i})`,
          completedAt: sql`${base}::timestamptz + make_interval(mins => ${i}, secs => 1)`,
          createdBy: USER
        }))
      )
      .execute();

    const [first, second] = [await connect(), await connect()];
    await Promise.all([
      writePlanningRun(first, skippedRow(company, "2290-02-01T00:00:00Z")),
      writePlanningRun(second, skippedRow(company, "2290-02-02T00:00:00Z"))
    ]);

    const ids = (await rowsOf(db, company.companyId)).map((r) => r.id);
    expect(ids).toHaveLength(PLANNING_RUN_RETENTION);
    expect(ids).not.toContain(`${company.prefix}-run-000`);
  });

  test("the row keeps its run's planned-order changes, the first PLANNING_RUN_CHANGE_LIMIT of them", async ({
    company,
    db
  }) => {
    const changes = Array.from(
      { length: PLANNING_RUN_CHANGE_LIMIT + 1 },
      (_, i) => createdOrder(company, `order-${String(i).padStart(4, "0")}`)
    );
    await writePlanningRun(
      db,
      skippedRow(company, "2290-02-01T00:00:00Z", changes)
    );

    const [run] = await rowsOf(db, company.companyId);
    const stored = await changesOf(db, company.companyId);
    expect(stored).toHaveLength(PLANNING_RUN_CHANGE_LIMIT);
    expect(stored[0]).toEqual({
      planningRunId: run?.id,
      plannedOrderId: "order-0000",
      change: "Created",
      quantity: 5
    });
    expect(stored.map((row) => row.plannedOrderId)).not.toContain(
      `order-${PLANNING_RUN_CHANGE_LIMIT}`
    );
  });

  test("the row keeps its run's action changes, each update with what it changed", async ({
    company,
    db
  }) => {
    const action = {
      itemId: company.partId,
      locationId: company.locationId,
      planningSegmentId: "",
      type: "Order" as const,
      status: "Open" as const,
      suggestedQuantity: 12,
      suggestedDate: "2290-01-08",
      latestOrderDate: "2290-01-01",
      supplierId: null,
      plannedOrderId: null,
      jobId: null,
      purchaseOrderLineId: null,
      policyName: "Fixed Reorder Quantity",
      reason: "Below reorder point"
    };
    await writePlanningRun(
      db,
      skippedRow(
        company,
        "2290-02-01T00:00:00Z",
        [],
        [
          {
            ...action,
            change: "Updated",
            planningActionId: "action-1",
            routine: false,
            fieldChanges: { suggestedQuantity: { from: 10, to: 12 } }
          },
          {
            ...action,
            change: "Deleted",
            planningActionId: "action-2",
            routine: false,
            fieldChanges: null
          }
        ]
      )
    );

    const [run] = await rowsOf(db, company.companyId);
    const stored = await db
      .selectFrom("planningRunActionChange")
      .select(["planningRunId", "planningActionId", "change", "fieldChanges"])
      .where("companyId", "=", company.companyId)
      .orderBy("planningActionId")
      .execute();
    expect(stored).toEqual([
      {
        planningRunId: run?.id,
        planningActionId: "action-1",
        change: "Updated",
        fieldChanges: { suggestedQuantity: { from: 10, to: 12 } }
      },
      {
        planningRunId: run?.id,
        planningActionId: "action-2",
        change: "Deleted",
        fieldChanges: null
      }
    ]);
  });
});
