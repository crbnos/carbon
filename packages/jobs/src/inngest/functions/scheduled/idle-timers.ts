// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The server half of the MES idle check (Settings → Production). A screen
// asks "Are you still working?" and stops the timer itself; this sweep covers
// the operator who walked away from a screen that can no longer ask: a closed
// tab, a sleeping tablet. Only companies with the check on are touched.

import { posting } from "@carbon/api/postings.server";
import { endAbandonedIdleTime } from "@carbon/database/idle-time";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

export const idleTimersFunction = inngest.createFunction(
  {
    id: "idle-timers",
    retries: 2,
    concurrency: { limit: 1 },
    triggers: { cron: "* * * * *" }
  },
  async ({ step, logger }) => {
    // Each step is memoized: a retry of the posting never ends time again.
    const ended = await step.run("end-abandoned-timers", () =>
      endAbandonedIdleTime(getJobDatabaseClient())
    );
    if (ended.length === 0) return { ended: 0 };

    await step.run("post-ended-time", async () => {
      const db = getJobDatabaseClient();
      // A batch's time posts when the batch completes, sliced per member.
      for (const event of ended.filter((e) => !e.jobOperationBatchId)) {
        // Posting books only what the event has not posted yet, so a retry
        // posts nothing twice; one that cannot post yet is taken by the
        // job-completion catch-up.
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
