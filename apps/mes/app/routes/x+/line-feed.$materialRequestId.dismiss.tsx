// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { dismissMaterialRequest } from "@carbon/database/material-request";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { materialRequestDismissValidator } from "#/services/models";

const logger = getLogger("mes", "line-feed-dismiss");

const refuse = (message: string) => ({ success: false as const, message });

/**
 * Dismisses a material request the floor no longer needs, with the reason.
 * Only an inventory editor (the line feeder) dismisses, as only a buyer
 * dismisses a purchase requisition.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId, permissions } = await authorize(
    request,
    Permissions.Mes.LineFeed.View
  );
  const { materialRequestId } = params;
  if (!materialRequestId) return refuse("Missing materialRequestId");
  if (
    !holdsGate(permissions, Permissions.Inventory.PickingLists.Edit, companyId)
  ) {
    return refuse("Only an inventory editor can dismiss a material request");
  }

  const validation = await validator(materialRequestDismissValidator).validate(
    await request.formData()
  );
  if (validation.error) return refuse("Say why the request is dismissed");

  // No API caller updates a request: the gate above is the check.
  const dismissed = await dismissMaterialRequest(getCarbonServiceRole(), {
    companyId,
    userId,
    materialRequestId,
    reason: validation.data.reason,
    at: datetime.timestamp()
  });
  if (dismissed.error) {
    logger.warning("Material request dismissal refused", {
      companyId,
      materialRequestId,
      error: dismissed.error
    });
    return refuse(dismissed.error);
  }
  return { success: true as const, message: "Request dismissed" };
}
