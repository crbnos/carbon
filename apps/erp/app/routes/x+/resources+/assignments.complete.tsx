// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { completeTrainingAssignmentWithCertificate } from "~/modules/resources/resources.server";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(
    completeTrainingAssignmentWithCertificate.input
  ).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.resources.completeTrainingAssignmentWithCertificate(input.data);
}

export async function loader() {
  return redirect(path.to.trainingAssignments);
}
