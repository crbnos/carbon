// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { createHelpCall } from "@carbon/database/help-call";
import { validator } from "@carbon/form";
import {
  HELP_CALL_NOT_NOTIFIED,
  notifyHelpCallCreated
} from "@carbon/lib/help-call";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { userContext } from "#/context";
import { getDatabaseClient } from "#/services/database.server";
import { helpCallValidator } from "#/services/models";

const logger = getLogger("mes", "help-call-new");

const refuse = (message: string) => ({ success: false as const, message });

/**
 * Raises a help call from the help sheet, or returns the caller's active one
 * for the same reason and station, then tells the reason's groups.
 */
export async function action({ request, context }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(request, {});

  const validation = await validator(helpCallValidator).validate(
    await request.formData()
  );
  if (validation.error) return refuse("Choose a reason");

  const locationId = context.get(userContext)?.locationId;
  if (!locationId) return refuse("No location");

  // The table has no API write: the insert holds the company and caller.
  const created = await createHelpCall(getDatabaseClient(), {
    ...validation.data,
    companyId,
    userId,
    locationId
  });
  if (!created.data) {
    if (created.cause) {
      logger.error("Failed to raise a help call", {
        companyId,
        error: created.cause
      });
    } else {
      logger.warning("Help call refused", { companyId, error: created.error });
    }
    return refuse(created.error);
  }

  const { id, notifyGroupIds } = created.data;
  try {
    await notifyHelpCallCreated({
      companyId,
      helpCallId: id,
      notifyGroupIds,
      from: userId
    });
  } catch (error) {
    logger.error("Failed to notify the help call's groups", {
      companyId,
      helpCallId: id,
      error
    });
    return refuse(HELP_CALL_NOT_NOTIFIED);
  }

  return {
    success: true as const,
    message: created.data.created ? "Help called" : "Already called",
    helpCallId: id,
    created: created.data.created
  };
}
