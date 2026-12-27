// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { LoaderFunctionArgs } from "react-router";

/** One job step's records, for the method editor's step panel. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  return await api.production.getJobStepRecords({
    stepId: params.stepId ?? ""
  });
}
