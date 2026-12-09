// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { holdsGate } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { erpPosting } from "#/services/erp";
import { materialRequestDeliveryValidator } from "#/services/models";

const logger = getLogger("mes", "line-feed-resolve");

const refuse = (message: string) => ({ success: false as const, message });

/**
 * Delivers a material request: the ERP posting issues the part from the bin
 * the feeder chose and resolves the request in one transaction. Without a
 * bin it only closes the request, which its requester may also do.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId, permissions } = await authorize(
    request,
    {}
  );
  const { materialRequestId } = params;
  if (!materialRequestId) return refuse("Missing materialRequestId");

  const validation = await validator(materialRequestDeliveryValidator).validate(
    await request.formData()
  );
  if (validation.error) return refuse("Choose a bin and a quantity");
  const { storageUnitId, quantity } = validation.data;

  // The posting runs as the system, so the gate is here.
  const isFeeder = holdsGate(
    permissions,
    { "inventory.pickingLists": "Edit" },
    companyId
  );
  if (storageUnitId && !isFeeder) {
    return refuse("Only an inventory editor can deliver material");
  }
  if (!isFeeder) {
    const own = await client
      .from("materialRequest")
      .select("id")
      .eq("id", materialRequestId)
      .eq("companyId", companyId)
      .eq("createdBy", userId)
      .maybeSingle();
    if (own.error) {
      logger.error("Failed to read the material request", {
        companyId,
        materialRequestId,
        error: own.error
      });
      return refuse("Failed to resolve the material request");
    }
    if (!own.data) {
      return refuse(
        "Only the requester or an inventory editor can resolve this request"
      );
    }
  }

  const resolved = await erpPosting(
    "issue",
    { companyId, userId },
    {
      type: "resolveMaterialRequest",
      materialRequestId,
      storageUnitId,
      quantity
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
