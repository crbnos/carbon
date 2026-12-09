// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { idleStopTimerAction } from "#/services/production-event.server";
import { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";

/** POSTed when "Are you still working?" goes unanswered (`IdleTimerCheck`). */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId, permissions } = await authorize(
    request,
    {}
  );
  return idleStopTimerAction(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      permitted: async (gate) => holdsGate(permissions, gate, companyId),
      numberUnit: assignSerialNumberOnFirstTouch
    },
    { request, companyId, userId }
  );
}
