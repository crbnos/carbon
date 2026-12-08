// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { path } from "~/utils/path";

/**
 * Reopen (Pending -> Draft): returns the count to entry so lines can be edited
 * again before posting.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["id"] });
  if ("invalid" in input) return input.invalid;
  const { id } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.inventory.updateInventoryCountStatus({
    id,
    status: "Draft"
  });
  return respond(args.request, result).redirect(path.to.inventoryCount(id), {
    message: "Count reopened"
  });
}
