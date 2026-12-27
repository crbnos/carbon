// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { jobReworkUnitsValidator } from "~/modules/production/production.models";

/** Saves a Draft or Planned rework job's units; the job's quantity follows. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(jobReworkUnitsValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  const result = await api.production.setJobReworkUnits({
    jobId: input.params.jobId,
    units: input.data.units
  });
  // A unit is refused (not in stock, released job, on another rework job).
  if (result.error) {
    return validationError({ fieldErrors: { units: result.error.message } });
  }
  return { success: true };
}
