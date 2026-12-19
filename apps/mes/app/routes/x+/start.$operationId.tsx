// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { rejectCrossSiteNavigation } from "@carbon/auth/middleware/security.server";
import { holdsGate } from "@carbon/database/access";
import type { LoaderFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { startOperationByScan } from "#/services/kanban-scan.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  // Writes on GET: a link on another site must not trigger it.
  rejectCrossSiteNavigation(request);
  // Starts a timer past RLS, as `x+/event.tsx` does.
  const { userId, companyId, permissions } = await authorize(
    request,
    postingGate("operation-timer", "Start")
  );
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  return startOperationByScan(
    {
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      permitted: (gate) => holdsGate(permissions, gate, companyId)
    },
    { request, companyId, userId, operationId }
  );
}
