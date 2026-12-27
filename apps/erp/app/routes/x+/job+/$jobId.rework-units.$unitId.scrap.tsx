// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { scrapReworkUnitValidator } from "~/modules/production/production.models";

/** Scraps part or all of a unit the rework job holds: its rework failed. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(scrapReworkUnitValidator).request(args, {
    params: ["jobId", "unitId"]
  });
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  const result = await api.production.scrapReworkUnit({
    jobReworkUnitId: input.params.unitId,
    quantity: input.data.quantity
  });
  if (result.error) {
    return validationError({ fieldErrors: { quantity: result.error.message } });
  }
  return { success: true };
}
