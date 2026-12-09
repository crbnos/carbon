// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { cancelMaterialRequest } from "@carbon/database/material-request";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";

const logger = getLogger("mes", "material-request-cancel");

/**
 * Cancels one of the caller's own open material requests. Only its requester
 * cancels, as only a requester cancels a purchase requisition; the building
 * block refuses anyone else's.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {});
  const { materialRequestId } = params;
  if (!materialRequestId) {
    return { success: false as const, message: "Missing materialRequestId" };
  }

  // No API caller updates a request; the write matches the requester.
  const cancelled = await cancelMaterialRequest(getCarbonServiceRole(), {
    companyId,
    userId,
    materialRequestId,
    at: datetime.timestamp()
  });
  if (cancelled.error) {
    logger.warning("Material request cancellation refused", {
      companyId,
      materialRequestId,
      error: cancelled.error
    });
    return { success: false as const, message: cancelled.error };
  }
  return { success: true as const, message: "Request cancelled" };
}
