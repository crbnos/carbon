// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { nonConformanceStatuses } from "~/modules/quality/quality.models";
import { path, requestReferrer } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(
    z.object({ status: z.enum(nonConformanceStatuses).exclude(["Closed"]) })
  ).request(args, { params: ["id"] });
  if ("invalid" in input) return input.invalid;
  const { id } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.quality.setIssueStatus({
    id,
    status: input.data.status
  });
  return respond(args.request, result).redirect(
    requestReferrer(args.request) ?? path.to.issueDetails(id),
    { message: "Updated issue status" }
  );
}
