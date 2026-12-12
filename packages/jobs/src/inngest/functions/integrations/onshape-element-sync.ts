// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { staticSchema } from "inngest";
import { inngest } from "../../client";
import {
  ONSHAPE_CHECKPOINTING,
  runOnshapeDrawingSync,
  runOnshapeElementSync,
  type SyncOnshapeDrawingInput,
  type SyncOnshapeElementInput
} from "./onshape-sync-element";

/**
 * One element's export as its own run, for callers that sync many elements
 * (the backfill `step.invoke`s it per item): each element's polls, sleeps and
 * fetch are this run's steps, so a long backfill stays under the per-run step
 * limit. One run per item at a time.
 */
export const onshapeElementSyncFunction = inngest.createFunction(
  {
    id: "onshape-element-sync",
    checkpointing: ONSHAPE_CHECKPOINTING,
    // As the backfill's: a 429 reschedules the step through RetryAfterError,
    // and each reschedule counts against this budget.
    retries: 10,
    concurrency: { key: "event.data.itemId", limit: 1 },
    triggers: {
      event: "carbon/onshape-element-sync",
      schema: staticSchema<SyncOnshapeElementInput>()
    }
  },
  async ({ event, step }) =>
    runOnshapeElementSync(step, getCarbonServiceRole(), event.data, "element")
);

/** One released drawing's PDF export as its own run (the backfill
 *  `step.invoke`s it per drawing), for the same reason as the element sync. */
export const onshapeDrawingSyncFunction = inngest.createFunction(
  {
    id: "onshape-drawing-sync",
    checkpointing: ONSHAPE_CHECKPOINTING,
    // As the backfill's: a 429 reschedules the step through RetryAfterError,
    // and each reschedule counts against this budget.
    retries: 10,
    concurrency: { key: "event.data.itemId", limit: 1 },
    triggers: {
      event: "carbon/onshape-drawing-sync",
      schema: staticSchema<SyncOnshapeDrawingInput>()
    }
  },
  async ({ event, step }) =>
    runOnshapeDrawingSync(step, getCarbonServiceRole(), event.data, "drawing")
);
