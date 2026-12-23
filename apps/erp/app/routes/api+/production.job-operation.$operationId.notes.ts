// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { jobOperationNoteValidator } from "~/modules/production/production.models";

/** The messages on a job operation, for the method editor's chat. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  return await api.production.getJobOperationNotes({
    jobOperationId: params.operationId ?? ""
  });
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(jobOperationNoteValidator).request(args, {
    params: ["operationId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.production.createJobOperationNote({
    jobOperationId: input.params.operationId,
    note: input.data.note
  });
}
