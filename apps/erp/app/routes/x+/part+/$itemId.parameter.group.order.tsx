// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { configurationParameterGroupOrderValidator } from "~/modules/items/items.models";
import { updateConfigurationParameterGroupOrder } from "~/modules/items/items.service";

const logger = getLogger("erp", "itemid-parameter-group-order");

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(request, Permissions.Parts.Parts.Edit);

  const { itemId } = params;
  if (!itemId) throw new Error("Could not find itemId");

  const formData = await request.formData();
  const validation = await validator(
    configurationParameterGroupOrderValidator
  ).validate(formData);

  if (validation.error) {
    logger.error("Invalid configuration parameter group order", {
      itemId,
      error: validation.error
    });
    return {
      success: false,
      error: "Invalid form data"
    };
  }

  const upsert = await updateConfigurationParameterGroupOrder(client, {
    ...validation.data
  });

  if (upsert.error) {
    logger.error("Failed to reorder configuration parameter groups", {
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
