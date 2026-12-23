// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import {
  jobFormRefusalField,
  reworkJobValidator
} from "~/modules/production/production.models";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(reworkJobValidator).request(args);
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  const result = await api.production.createReworkJob({
    ...input.data,
    customFields: input.formData
      ? setCustomFields(input.formData, { isCreate: true })
      : undefined
  });
  // The item cannot be made: say so on the item field.
  if (result.error?.category === "rule") {
    return validationError({ fieldErrors: { itemId: result.error.message } });
  }
  // A unit is refused (not in stock, on another rework job): say so on the
  // units.
  if (result.error?.category === "validation") {
    return validationError({ fieldErrors: { units: result.error.message } });
  }
  const field = jobFormRefusalField(result.error?.category);
  if (result.error && field) {
    return validationError({ fieldErrors: { [field]: result.error.message } });
  }
  if (result.error) {
    return respond(args.request, result).redirect(path.to.newJob);
  }
  throw redirect(path.to.job(result.data.jobId));
}
