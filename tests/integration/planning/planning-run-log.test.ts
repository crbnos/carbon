// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The MRP run log: one `planningRun` row per run, for every outcome, and
// never more than the newest PLANNING_RUN_RETENTION rows per company.

import type { KyselyDatabase } from "@carbon/database/client";
import { lockCompanyPlanning } from "@carbon/database/planning-lock";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import {
  PLANNING_RUN_RETENTION,
  writePlanningRun,
  ZERO_PLANNING_RUN_COUNTS
} from "@packages/planning/src/mrp/planning-run-log";
import { type Company, USER } from "@tests/helpers/company";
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

    await writePlanningRun(db, {
      companyId: company.companyId,
      createdBy: USER,
      trigger: "Manual",
      triggerReason: null,
      status: "Skipped",
      startedAt: "2290-02-01T00:00:00Z",
      errorMessage: null,
      worklistSaved: false,
      ...ZERO_PLANNING_RUN_COUNTS
    });

    const ids = (await rowsOf(db, company.companyId)).map((r) => r.id);
    expect(ids).toHaveLength(PLANNING_RUN_RETENTION);
    expect(ids[0]).toBe(`${company.prefix}-run-001`);
    expect(ids).not.toContain(`${company.prefix}-run-000`);
  });
});
