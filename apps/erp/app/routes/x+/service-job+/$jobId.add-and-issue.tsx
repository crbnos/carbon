// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { issueServiceJobPart } from "~/modules/service/service.server";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(
    issueServiceJobPart.input.omit({ serviceJobId: true })
  ).request(args, { params: ["jobId"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request, Permissions.Service.Jobs.Edit);
  return api.service.issueServiceJobPart({
    ...input.data,
    serviceJobId: input.params.jobId
  });
}
