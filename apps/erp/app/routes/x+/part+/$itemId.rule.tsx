// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { configurationRuleValidator } from "~/modules/items/items.models";
import { upsertConfigurationRule } from "~/modules/items/items.service";

const logger = getLogger("erp", "itemid-rule");

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.Parts.Edit
  );

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const formData = await request.formData();
  const validation = await validator(configurationRuleValidator).validate(
    formData
  );

  if (validation.error) {
    return {
      success: false,
      error: "Invalid form data"
    };
  }

  const upsert = await upsertConfigurationRule(client, {
    ...validation.data,
    itemId,
    companyId,
    updatedBy: userId
  });

  if (upsert.error) {
    logger.error("Failed to save the configuration rule", {
      itemId,
      error: upsert.error
    });
    return {
      success: false,
      error: upsert.error.message
    };
  }

  return {
    success: true
  };
}
