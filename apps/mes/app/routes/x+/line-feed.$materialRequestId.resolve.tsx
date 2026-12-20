// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { erpPosting } from "#/services/erp";
import { materialRequestDeliveryValidator } from "#/services/models";
import { queueWriteGate } from "#/utils/queues";

const logger = getLogger("mes", "line-feed-resolve");

const refuse = (message: string) => ({ success: false as const, message });

/**
 * Delivers a material request: the ERP posting issues the part from the bin
 * the feeder chose, or the serials or batches they scanned into the request's
 * unit, and resolves the request in one transaction. With neither it only
 * closes the request.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  // A requester who no longer needs the material cancels it instead (`…cancel.tsx`).
  const { client, companyId, userId } = await authorize(
    request,
    queueWriteGate("lineFeed", postingGate("issue", "resolveMaterialRequest"))
  );
  const { materialRequestId } = params;
  if (!materialRequestId) return refuse("Missing materialRequestId");

  const validation = await validator(materialRequestDeliveryValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return refuse("Choose a bin and a quantity, or scan the lots");
  }
  const { storageUnitId, quantity, lots } = validation.data;

  const resolved = await erpPosting(
    "issue",
    { companyId, userId, client },
    {
      type: "resolveMaterialRequest",
      materialRequestId,
      storageUnitId,
      quantity,
      ...(lots.length > 0 ? { trackedEntities: lots } : {})
    }
  );
  if (resolved.error) {
    const context = { companyId, materialRequestId, error: resolved.error };
    if (resolved.error.status < 500) {
      logger.warning("Material request delivery refused", context);
      return refuse(resolved.error.message);
    }
    logger.error("Failed to resolve the material request", context);
    return refuse("Failed to resolve the material request");
  }
  return { success: true as const, message: resolved.data.message };
}
