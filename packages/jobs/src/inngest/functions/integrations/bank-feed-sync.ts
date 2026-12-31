// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getIntegrationIdsByRole } from "@carbon/ee";
import { syncBankFeed } from "@carbon/ee/banking.server";
import type { Events } from "@carbon/lib/events";
import { chunkArray } from "@carbon/utils/arrays";
import { staticSchema } from "inngest";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";

/** Manual requests, webhooks and the sweep serialize at the same checkpoint. */
export const bankFeedSyncFunction = inngest.createFunction(
  {
    id: "bank-feed-sync",
    retries: 3,
    concurrency: {
      key: 'event.data.companyId + ":" + event.data.feedId',
      limit: 1
    },
    triggers: {
      event: "carbon/bank-feed-sync",
      schema: staticSchema<Events["carbon/bank-feed-sync"]["data"]>()
    }
  },
  async ({ event, step }) =>
    // Keep credentials, rows and checkpoints out of Inngest step results.
    step.run("pull-and-import", () =>
      syncBankFeed(
        getJobDatabaseClient(),
        event.data.companyId,
        event.data.feedId
      )
    )
);

/** Recover missed webhook deliveries and poll providers without webhooks. */
export const bankFeedSweepFunction = inngest.createFunction(
  { id: "bank-feed-sweep", retries: 2, triggers: { cron: "15 * * * *" } },
  async ({ step }) => {
    const targets = await step.run("find-bank-feeds", async () => {
      const ids = getIntegrationIdsByRole("banking");
      if (!ids.length) return [];
      return getJobDatabaseClient()
        .selectFrom("bankFeed as f")
        .innerJoin("bankFeedConnection as c", (join) =>
          join
            .onRef("c.companyId", "=", "f.companyId")
            .onRef("c.id", "=", "f.connectionId")
        )
        .innerJoin("companyIntegration as i", (join) =>
          join
            .onRef("i.companyId", "=", "c.companyId")
            .onRef("i.id", "=", "c.integration")
        )
        .select(["f.companyId", "f.id as feedId"])
        .where("i.id", "in", ids)
        .where("i.active", "=", true)
        .where("c.status", "=", "active")
        .where("f.active", "=", true)
        .execute();
    });
    for (const batch of chunkArray(targets, 500)) {
      await step.sendEvent(
        "dispatch-bank-feeds",
        batch.map((data) => ({ name: "carbon/bank-feed-sync" as const, data }))
      );
    }
    return { targets: targets.length };
  }
);
