// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MES idle check's writes (Settings → Production,
// `companySettings.operationIdleTimeoutMinutes`). The screen stamps activity
// and asks "Are you still working?"; the database decides what ends and when.
// Time always ends when the operator was last seen, so the idle minutes are
// not counted. Only Setup and Labor end: Machine time is the machine's.

import { type Kysely, type RawBuilder, sql } from "kysely";
import type { KyselyDatabase } from "./client";

type Db = Kysely<KyselyDatabase>;

export type EndedIdleTime = {
  id: string;
  companyId: string;
  employeeId: string;
  jobOperationBatchId: string | null;
};

/** Past the timeout the screen asks for a minute, and its heartbeat lags a minute: the sweep waits for both. */
const SWEEP_SLACK = "3 minutes";
/** Events per sweep; the next run takes the rest. */
const SWEEP_LIMIT = 500;

/**
 * One statement, in companies with the check on. `GREATEST` skips a NULL, so
 * an operator with no heartbeat is last seen when the event started.
 * `SKIP LOCKED` leaves an event a Pause holds to that Pause, and the outer
 * `endTime IS NULL` re-check means a retry or an overlapping call ends
 * nothing twice.
 */
async function endAtLastSeen(
  db: Db,
  where: RawBuilder<unknown>,
  updatedBy: RawBuilder<unknown>
) {
  const { rows } = await sql<EndedIdleTime>`
    WITH idle AS (
      SELECT pe."id", GREATEST(pe."startTime", oa."lastActiveAt") AS "lastSeen"
      FROM "productionEvent" pe
      JOIN "companySettings" cs
        ON cs."id" = pe."companyId"
       AND cs."operationIdleTimeoutMinutes" IS NOT NULL
      LEFT JOIN "operatorActivity" oa
        ON oa."companyId" = pe."companyId"
       AND oa."employeeId" = pe."employeeId"
      WHERE pe."endTime" IS NULL
        AND pe."type" IN ('Setup', 'Labor')
        AND ${where}
      LIMIT ${SWEEP_LIMIT}
      FOR UPDATE OF pe SKIP LOCKED
    )
    UPDATE "productionEvent" pe
       SET "endTime" = idle."lastSeen", "updatedBy" = ${updatedBy}
      FROM idle
     WHERE pe."id" = idle."id" AND pe."endTime" IS NULL
    RETURNING pe."id", pe."companyId", pe."employeeId", pe."jobOperationBatchId"
  `.execute(db);
  return rows;
}

/** The operator did not answer, or said they stopped: end their time. */
export function endOperatorIdleTime(
  db: Db,
  args: { companyId: string; employeeId: string }
) {
  return endAtLastSeen(
    db,
    sql`pe."companyId" = ${args.companyId} AND pe."employeeId" = ${args.employeeId}`,
    sql`${args.employeeId}`
  );
}

/** The sweep: operators silent past their company's timeout, whose screen can no longer ask. */
export function endAbandonedIdleTime(db: Db) {
  return endAtLastSeen(
    db,
    sql`GREATEST(pe."startTime", oa."lastActiveAt")
          < now() - make_interval(mins => cs."operationIdleTimeoutMinutes")
                  - ${SWEEP_SLACK}::interval`,
    sql`'system'`
  );
}

/** The operator touched a screen while their timer ran. Stamped by the database's clock, the one the sweep reads. */
export async function recordOperatorActivity(
  db: Db,
  args: { companyId: string; employeeId: string }
) {
  await db
    .insertInto("operatorActivity")
    .values({ ...args, lastActiveAt: sql`now()` })
    .onConflict((oc) =>
      oc
        .columns(["companyId", "employeeId"])
        .doUpdateSet({ lastActiveAt: sql`now()` })
    )
    .execute();
}
