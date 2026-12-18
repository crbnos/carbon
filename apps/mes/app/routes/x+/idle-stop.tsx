// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { idleStopTimerAction } from "#/services/production-event.server";

/** POSTed when "Are you still working?" goes unanswered (`IdleTimerCheck`). */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // Ends the operator's timers past RLS, as an End on `x+/event.tsx` does.
  // Without it the sweep (`endAbandonedIdleTime`) still ends them.
  const { companyId, userId } = await authorize(
    request,
    postingGate("operation-timer", "End")
  );
  return idleStopTimerAction(
    { serviceRole: getCarbonServiceRole(), db: getDatabaseClient },
    { request, companyId, userId }
  );
}
