// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { flushAllClaims } from "@carbon/auth/users.server";
import { PERMISSION_CACHE_FLUSH_EVENT } from "@carbon/lib/events";
import { inngest } from "../../client";

/**
 * Drops every cached permission claim. The deploy sends this after migrations
 * apply, and the new ERP again once its Inngest sync registered this function
 * (the first send can predate it): a migration cannot reach Redis. A rerun only
 * costs one database read per user.
 */
export const permissionCacheFlushFunction = inngest.createFunction(
  {
    id: "permission-cache-flush",
    retries: 3,
    concurrency: { limit: 1 },
    triggers: { event: PERMISSION_CACHE_FLUSH_EVENT }
  },
  async ({ step, logger }) => {
    const flushed = await step.run("flush-permission-cache", () =>
      flushAllClaims()
    );
    logger.info("Flushed cached permission claims", { flushed });
    return { flushed };
  }
);
