// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { autoStartTimerAction } from "#/services/production-event.server";
import { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";

/** POSTed once when an operation screen opens (`useAutoStartTimer`). */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");
  const { client, companyId, userId, consoleMode, permissions } =
    await authorize(request, {});
  return autoStartTimerAction(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      permitted: async (gate) => holdsGate(permissions, gate, companyId),
      numberUnit: assignSerialNumberOnFirstTouch
    },
    { request, companyId, userId, consoleMode, jobOperationId: operationId }
  );
}
