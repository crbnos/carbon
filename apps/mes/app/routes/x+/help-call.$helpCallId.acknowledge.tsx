// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import type { ActionFunctionArgs } from "react-router";
import { helpCallMoveAction } from "#/services/help-call.server";

export async function action(args: ActionFunctionArgs) {
  assertIsPost(args.request);
  return helpCallMoveAction(args, "Acknowledged");
}
