// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { originOf } from "@carbon/api/service-fn.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import {
  bulkPermissionsAllMatchingValidator,
  bulkPermissionsValidator
} from "~/modules/users/users.models";
import { getParams, path } from "~/utils/path";
import { startBackgroundBulkAction } from "~/utils/table-jobs.server";

export async function action(args: ActionFunctionArgs) {
  // Both paths run in the background job, which writes each person in its own
  // transaction and checks the person subject's feature (`canRunBulkAction`).
  const { ip } = originOf(args.request);
  const allMatching = (await args.request.clone().formData()).get(
    "allMatching"
  );
  if (allMatching) {
    const input = await validator(bulkPermissionsAllMatchingValidator).request(
      args
    );
    if ("invalid" in input) return input.invalid;
    const started = await startBackgroundBulkAction(
      args.request,
      "users.permissions",
      { allMatching },
      {
        grants: input.data.grants,
        addOnly: input.data.editType === "add",
        ...(ip ? { ip } : {})
      }
    );
    if (started) return started;
  }

  const input = await validator(bulkPermissionsValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const started = await startBackgroundBulkAction(
    args.request,
    "users.permissions",
    { ids: [...new Set(input.data.userIds)] },
    {
      grants: input.data.grants,
      addOnly: input.data.editType === "add",
      ...(ip ? { ip } : {})
    }
  );
  // The selection posts as a navigating form, so the answer is a redirect.
  return respond(
    args.request,
    started ?? { error: { message: "The bulk action could not start" } }
  ).redirect(`${path.to.employeeAccounts}?${getParams(args.request)}`, {
    message: "Updating user permissions",
    onError: path.to.employeeAccounts
  });
}
