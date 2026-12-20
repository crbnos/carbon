// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { idleStopTimerAction } from "#/services/production-event.server";

/** POSTed when "Are you still working?" goes unanswered (`IdleTimerCheck`). */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // A timer End, as on `x+/event.tsx`. Without it the sweep
  // (`endAbandonedIdleTime`) still ends the operator's timers.
  const { client, companyId, userId } = await authorize(
    request,
    postingGate("operation-timer", "End")
  );
  return idleStopTimerAction(
    { client, db: getDatabaseClient },
    { request, companyId, userId }
  );
}
