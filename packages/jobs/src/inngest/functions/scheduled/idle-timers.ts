// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The server half of the MES idle check (Settings → Production). A screen
// asks "Are you still working?" and stops the timer itself; this sweep covers
// the operator who walked away from a screen that can no longer ask: a closed
// tab, a sleeping tablet. Only companies with the check on are touched.

import { posting } from "@carbon/api/postings.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

/**
 * Past the timeout, the screen asks and waits a minute, and its heartbeat is
 * throttled to a minute: three minutes more lets a screen that is still open
 * answer first.
 */
const SWEEP_SLACK = "3 minutes";
/** Rows per run; the next minute's run takes the rest. */
const SWEEP_LIMIT = 500;

/**
 * Ends the Setup and Labor time of operators silent past their company's
 * timeout, at when they were last seen: their last heartbeat, or the event's
 * own start when that is later (a timer started from another device).
 * Machine time is the machine's and keeps running.
 *
 * One statement. `SKIP LOCKED` leaves an event a Pause is ending right now to
 * that Pause, and `endTime IS NULL` is checked again after the lock, so a
 * retry or an overlapping run ends nothing twice.
 */
export async function endAbandonedTimers(db: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    id: string;
    companyId: string;
    employeeId: string;
    jobOperationBatchId: string | null;
  }>`
    WITH idle AS (
      SELECT pe."id",
        GREATEST(pe."startTime", COALESCE(oa."lastActiveAt", pe."startTime")) AS "lastSeen"
      FROM "productionEvent" pe
      JOIN "companySettings" cs
        ON cs."id" = pe."companyId"
       AND cs."operationIdleTimeoutMinutes" IS NOT NULL
      LEFT JOIN "operatorActivity" oa
        ON oa."companyId" = pe."companyId"
       AND oa."employeeId" = pe."employeeId"
      WHERE pe."endTime" IS NULL
        AND pe."type" IN ('Setup', 'Labor')
        AND GREATEST(pe."startTime", COALESCE(oa."lastActiveAt", pe."startTime"))
          < now()
            - make_interval(mins => cs."operationIdleTimeoutMinutes")
            - ${SWEEP_SLACK}::interval
      LIMIT ${SWEEP_LIMIT}
      FOR UPDATE OF pe SKIP LOCKED
    )
    UPDATE "productionEvent" pe
       SET "endTime" = idle."lastSeen", "updatedBy" = 'system'
      FROM idle
     WHERE pe."id" = idle."id" AND pe."endTime" IS NULL
    RETURNING pe."id", pe."companyId", pe."employeeId", pe."jobOperationBatchId"
  `.execute(db);
  return rows;
}

export const idleTimersFunction = inngest.createFunction(
  { id: "idle-timers", retries: 2, concurrency: { limit: 1 } },
  { cron: "* * * * *" },
  async ({ step, logger }) => {
    // Each step is memoized: a retry of the posting never ends time again.
    const ended = await step.run("end-abandoned-timers", () =>
      endAbandonedTimers(getJobDatabaseClient())
    );
    if (ended.length === 0) return { ended: 0 };

    await step.run("post-ended-time", async () => {
      const db = getJobDatabaseClient();
      // A batch's time posts when the batch completes, sliced per member.
      for (const event of ended.filter((e) => !e.jobOperationBatchId)) {
        // Posting is keyed by the event, so a repeat posts nothing twice;
        // one that cannot post yet is taken by the job-completion catch-up.
        const posted = await posting(
          "post-production-event",
          { db, companyId: event.companyId, userId: event.employeeId },
          { productionEventId: event.id }
        );
        if (posted.error) {
          logger.error("Failed to post idle-ended time", {
            companyId: event.companyId,
            productionEventId: event.id,
            error: posted.error
          });
        }
      }
    });
    return { ended: ended.length };
  }
);
