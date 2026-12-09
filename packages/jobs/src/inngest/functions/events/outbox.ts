// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getJobDatabaseClient } from "../../../db";
import { drainEventOutbox, maintainEventOutbox } from "../../../event-outbox";
import { inngest } from "../../client";

/**
 * The backstop for the ERP's outbox relay: sends what it has not within a
 * minute. Where a relay runs (ECS) this finds nothing. Where none can (the ERP
 * on Vercel) it is the only sender, and events arrive within a minute instead
 * of a second. It also reports dead-lettered events and prunes old ones.
 */
export const eventOutboxFunction = inngest.createFunction(
  { id: "event-outbox", retries: 0, concurrency: 1 },
  { cron: "* * * * *" },
  async ({ step }) => {
    const db = getJobDatabaseClient();
    const drained = await step.run("drain", () =>
      drainEventOutbox(db, (events) => inngest.send(events))
    );
    const maintained = await step.run("maintain", () =>
      maintainEventOutbox(db)
    );
    return { ...drained, ...maintained };
  }
);
