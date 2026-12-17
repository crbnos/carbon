// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inngest } from "@carbon/jobs/inngest";
import type { Events } from "@carbon/lib/events";
import { getLogger } from "@carbon/logger";
import { staticSchema } from "inngest";
import { upgradeJobMethod } from "~/modules/items/items.service";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "method-upgrade");

/**
 * Upgrades one job's method to a released version. One job at a time per job,
 * so two upgrades of it never race. A refusal (the job changed, or needs a
 * person to choose) ends the run: the rollout shows the job's state. A retry
 * after a commit finds it by its idempotency key and commits nothing more.
 */
export const methodUpgradeFunction = inngest.createFunction(
  {
    id: "method-upgrade",
    retries: 3,
    concurrency: { limit: 1, key: "event.data.jobId" },
    triggers: {
      event: "carbon/method-upgrade",
      schema: staticSchema<Events["carbon/method-upgrade"]["data"]>()
    }
  },
  async ({ event, step }) =>
    step.run("upgrade", async () => {
      const result = await upgradeJobMethod(getDatabaseClient(), event.data);
      if (result.ok) {
        return {
          upgraded: true,
          revision: result.revision,
          replayed: result.replayed
        };
      }
      logger.info("A job method upgrade was refused", {
        companyId: event.data.companyId,
        jobId: event.data.jobId,
        makeMethodId: event.data.makeMethodId,
        error: result.error
      });
      return { upgraded: false, error: result.error };
    })
);
