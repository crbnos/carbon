// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { inspectionDocumentCopyFromValidator } from "~/modules/quality/quality.models";

/** The editor's Copy From window: overwrites the Draft plan with the picked one. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(inspectionDocumentCopyFromValidator).request(
    args,
    { params: ["id"] }
  );
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.quality.copyInspectionDocumentFrom({
    id: input.params.id,
    copyFromId: input.data.copyFromId
  });
}
