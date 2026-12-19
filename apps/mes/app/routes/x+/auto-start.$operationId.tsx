// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { userContext } from "#/context";
import { getDatabaseClient } from "#/services/database.server";
import { autoStartTimerAction } from "#/services/production-event.server";
import { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";

/** POSTed once when an operation screen opens (`useAutoStartTimer`). */
export async function action({ request, params, context }: ActionFunctionArgs) {
  assertIsPost(request);
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");
  // Starts a timer past RLS, as a Start on `x+/event.tsx` does.
  const { client, companyId, userId, permissions } = await authorize(
    request,
    postingGate("operation-timer", "Start")
  );
  // `userMiddleware` resolved the pin-in only for a console session.
  const consoleOperator =
    context.get(userContext)?.pinnedInUser?.userId === userId;
  return autoStartTimerAction(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      // Priorities Edit starts out of the next-job order; not a page gate.
      permitted: async (gate) => holdsGate(permissions, gate, companyId),
      numberUnit: assignSerialNumberOnFirstTouch
    },
    { request, companyId, userId, consoleOperator, jobOperationId: operationId }
  );
}
