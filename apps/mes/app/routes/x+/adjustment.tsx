// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import {
  insertManualInventoryAdjustment,
  inventoryAdjustmentValidator
} from "#/services/inventory.service";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // The acting person's client, so the ERP posting checks their permission
  // too: the service role passes every check.
  const { client, companyId, userId } = await authorize(
    request,
    postingGate("post-inventory-adjustment")
  );

  const formData = await request.formData();
  const validation = await validator(inventoryAdjustmentValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }
  const { ...d } = validation.data;

  const itemLedger = await insertManualInventoryAdjustment(client, {
    ...d,
    companyId,
    createdBy: userId
  });

  if (itemLedger.error) {
    return {
      success: false,
      message:
        itemLedger.error.message ||
        "Failed to create manual inventory adjustment"
    };
  }

  return {
    success: true
  };
}
