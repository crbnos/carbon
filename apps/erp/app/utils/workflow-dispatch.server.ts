// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NO_ORIGIN } from "@carbon/api/service-fn.server";
import {
  setWorkflowDispatch,
  type WorkflowDispatch
} from "@carbon/jobs/inngest";

const dispatch: WorkflowDispatch = async (
  name,
  { permissions, ...context },
  args
) => {
  // Keep the large operation catalog out of startup until the first action.
  const { callOperation } = await import("~/routes/api+/v1+/lib/call.server");
  return callOperation(
    name,
    {
      ...context,
      authKind: "session",
      permissions,
      // readOwnerPermissions already checked the owner is an employee.
      role: "employee",
      origin: NO_ORIGIN
    },
    args
  );
};

/** Either an Inngest request or Test Run can be the first workflow on this process. */
export function wireWorkflowDispatch() {
  setWorkflowDispatch(dispatch);
}
