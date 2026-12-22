// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { requestPurchaseForMaterialRequest } from "#/services/purchase-requisition.server";

const logger = getLogger("mes", "line-feed-purchase");

const refuse = (message: string) => ({ success: false as const, message });

/**
 * Asks purchasing for the part a material request is waiting on, when the
 * feeder has none to deliver. The request stays open: it is delivered once
 * the part arrives. Asking twice answers with the requisition already out.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId, permissions } = await authorize(
    request,
    Permissions.Mes.LineFeed.View
  );
  const { materialRequestId } = params;
  if (!materialRequestId) return refuse("Missing materialRequestId");
  // The write runs as the system, so the gate is here: whoever delivers a
  // request may ask purchasing for it.
  if (
    !holdsGate(permissions, Permissions.Inventory.PickingLists.Edit, companyId)
  ) {
    return refuse("Only an inventory editor can request a purchase here");
  }

  try {
    const requested = await requestPurchaseForMaterialRequest(
      getDatabaseClient(),
      { companyId, userId, materialRequestId }
    );
    if (requested.isErr()) return refuse(requested.error.message);
    return {
      success: true as const,
      message: requested.value.created
        ? "Sent to purchasing"
        : "Purchasing already has this request"
    };
  } catch (error) {
    logger.error("Failed to request a purchase for a material request", {
      companyId,
      materialRequestId,
      error
    });
    return refuse("Failed to send the request to purchasing");
  }
}
