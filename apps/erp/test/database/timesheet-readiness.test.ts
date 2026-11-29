// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomUUID } from "node:crypto";
import { getTimesheetCloseReadiness } from "@carbon/database/timesheet-readiness";
import type { Client } from "pg";
import { describe, expect } from "vitest";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// The fixtures are inserted with `session_replication_role = replica` (foreign
// keys and triggers off) so they need no group, location or employee type
// behind them.

// 2024-01-08 and 2024-01-15 are Mondays, the only shift day. Both are in
// the past: `get_missing_timesheet_days` never lists a day after yesterday.
const PERIOD = { startDate: "2024-01-08", endDate: "2024-01-21" };

/** A DCAA company with one Monday-shift employee and one Draft entry on
 *  2024-01-15: one open entry and one missing day (2024-01-08). The closing
 *  user holds `accounting` only, with no `people` or `projects` view. */
async function closingIn(client: Client, mode: "DCAA" | "Standard") {
  const suffix = randomUUID().slice(0, 8);
  const companyId = `t-${suffix}-company`;
  const employeeId = `t-${suffix}-employee`;
  const closerId = randomUUID();
  const period = { companyId, ...PERIOD };
  await client.query("SET LOCAL session_replication_role = replica");
  await client.query(
    `INSERT INTO "company" ("id", "name", "companyGroupId", "baseCurrencyCode", "timezone")
   VALUES ($1, $1, $1, 'USD', 'America/New_York')`,
    [companyId]
  );
  await client.query(
    `INSERT INTO "companySettings" ("id", "timekeepingControls") VALUES ($1, $2)
   ON CONFLICT ("id") DO UPDATE SET "timekeepingControls" = EXCLUDED."timekeepingControls"`,
    [companyId, mode]
  );
  await client.query(
    `INSERT INTO "employee" ("id", "companyId", "employeeTypeId", "active")
   VALUES ($1, $2, 'none', true)`,
    [employeeId, companyId]
  );
  const shift = await client.query<{ id: string }>(
    `INSERT INTO "shift" ("name", "startTime", "endTime", "locationId", "monday", "tuesday",
                        "wednesday", "thursday", "friday", "saturday", "sunday", "companyId", "createdBy")
   VALUES ('Readiness test', '08:00', '16:00', 'none', true, false,
           false, false, false, false, false, $1, 'system')
   RETURNING "id"`,
    [companyId]
  );
  await client.query(
    `INSERT INTO "employeeShift" ("employeeId", "shiftId", "companyId") VALUES ($1, $2, $3)`,
    [employeeId, shift.rows[0]!.id, companyId]
  );
  await client.query(
    `INSERT INTO "timesheetEntry" ("companyId", "employeeId", "entryDate", "projectId",
                                 "laborCategoryId", "hours", "status", "createdBy")
   VALUES ($1, $2, '2024-01-15', 'none', 'none', 8, 'Draft', 'system')`,
    [companyId, employeeId]
  );
  await client.query(
    `INSERT INTO "user" ("id", "email") VALUES ($1, $1 || '@readiness-test.invalid')`,
    [closerId]
  );
  await client.query(
    `INSERT INTO "userToCompany" ("userId", "companyId", "role") VALUES ($1, $2, 'employee')`,
    [closerId, companyId]
  );
  await client.query(
    `INSERT INTO "userPermission" ("id", "permissions")
   VALUES ($1, jsonb_build_object('accounting_view', jsonb_build_array($2::text)))`,
    [closerId, companyId]
  );
  await client.query("SET LOCAL session_replication_role = origin");

  /** What the closing user's own client would count, under its RLS. */
  async function countAsCloser() {
    await client.query(
      `SELECT set_config('request.jwt.claims', jsonb_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
      [closerId]
    );
    await client.query("SET LOCAL ROLE authenticated");
    try {
      const entries = await client.query<{ count: string }>(
        `SELECT count(*) AS "count" FROM "timesheetEntry" WHERE "companyId" = $1`,
        [companyId]
      );
      const missing = await client.query<{ count: string }>(
        `SELECT count(*) AS "count" FROM get_missing_timesheet_days($1, $2::date, $3::date)`,
        [companyId, period.startDate, period.endDate]
      );
      return Number(entries.rows[0]?.count) + Number(missing.rows[0]?.count);
    } finally {
      await client.query("RESET ROLE");
    }
  }

  return { companyId, period, countAsCloser };
}

describe("getTimesheetCloseReadiness against a migrated database", () => {
  databaseTest(
    "counts the open entries and the missing days in DCAA mode",
    () =>
      inRolledBackTransaction(async ({ db, client }) => {
        const { period } = await closingIn(client, "DCAA");
        expect(await getTimesheetCloseReadiness(db, period)).toEqual({
          failing: true,
          count: 2
        });
      })
  );

  databaseTest(
    "gives the same count to a closing user without people or projects view",
    () =>
      inRolledBackTransaction(async ({ db, client }) => {
        const { period, countAsCloser } = await closingIn(client, "DCAA");
        // Under its own RLS, the closing user sees no entry and no missing day.
        expect(await countAsCloser()).toBe(0);
        // The check reads with the privileged client, so the count is complete.
        expect(await getTimesheetCloseReadiness(db, period)).toEqual({
          failing: true,
          count: 2
        });
      })
  );

  databaseTest("passes in Standard mode", () =>
    inRolledBackTransaction(async ({ db, client }) => {
      const { period } = await closingIn(client, "Standard");
      expect(await getTimesheetCloseReadiness(db, period)).toEqual({
        failing: false,
        count: 0
      });
    })
  );

  databaseTest(
    "does not count a Posted entry, and its day is not missing",
    () =>
      inRolledBackTransaction(async ({ db, client }) => {
        const { companyId, period } = await closingIn(client, "DCAA");
        await client.query("SET LOCAL session_replication_role = replica");
        await client.query(
          `UPDATE "timesheetEntry" SET "status" = 'Posted' WHERE "companyId" = $1`,
          [companyId]
        );
        await client.query("SET LOCAL session_replication_role = origin");
        // Only 2024-01-08 is left: a missing day.
        expect(await getTimesheetCloseReadiness(db, period)).toEqual({
          failing: true,
          count: 1
        });
      })
  );
});
