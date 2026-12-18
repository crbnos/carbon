// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobCompletePermission } from "@carbon/api/postings";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { rejectCrossSiteNavigation } from "@carbon/auth/middleware/security.server";
import type { LoaderFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { erpPosting } from "#/services/erp";
import { endOperationByScan } from "#/services/kanban-scan.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  // Writes on GET: a link on another site must not trigger it.
  rejectCrossSiteNavigation(request);
  // The kanban Complete card records what `x+/complete.tsx` records, under the
  // same gate: reaching the target closes the operation, as it does there.
  const { client, userId, companyId } = await authorize(
    request,
    jobCompletePermission
  );

  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  return endOperationByScan(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      post: erpPosting,
      db: getDatabaseClient
    },
    { request, companyId, userId, operationId }
  );
}
