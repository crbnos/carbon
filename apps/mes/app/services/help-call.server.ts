// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { holdsGate } from "@carbon/database/access";
import {
  consoleMayMove,
  type HelpCallMove,
  moveHelpCall
} from "@carbon/database/help-call";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { userContext } from "#/context";
import { getDatabaseClient } from "./database.server";

const logger = getLogger("mes", "help-call");

/**
 * The action of a help call move route. The building block holds the rule:
 * a responder is a help call editor or in a reason's notify group, and only
 * the caller cancels. A console only cancels (`consoleMayMove`).
 */
export async function helpCallMoveAction(
  { request, params, context }: ActionFunctionArgs,
  to: HelpCallMove
) {
  const { companyId, userId, permissions } = await authorize(request, {});
  const { helpCallId } = params;
  if (!helpCallId) {
    return { success: false as const, message: "Missing helpCallId" };
  }
  if (context.get(userContext)?.consoleMode && !consoleMayMove(to)) {
    return {
      success: false as const,
      message: "Answer help calls from the Help calls board"
    };
  }

  // The table has no API write: the UPDATE holds the company and the rule.
  const moved = await moveHelpCall(getDatabaseClient(), {
    companyId,
    userId,
    helpCallId,
    to,
    canEdit: holdsGate(
      permissions,
      { "production.helpCalls": "Edit" },
      companyId
    ),
    at: datetime.timestamp()
  });
  if (moved.error) {
    if (moved.cause) {
      logger.error("Failed to move a help call", {
        companyId,
        helpCallId,
        to,
        error: moved.cause
      });
    } else {
      logger.warning("Help call move refused", {
        companyId,
        helpCallId,
        to,
        error: moved.error
      });
    }
    return { success: false as const, message: moved.error };
  }
  return { success: true as const, message: MOVE_MESSAGES[to] };
}

const MOVE_MESSAGES: Record<HelpCallMove, string> = {
  Acknowledged: "On the way",
  Resolved: "Help call resolved",
  Cancelled: "Help call cancelled"
};
