// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { maintenanceDispatchStatuses } from "~/modules/resources/resources.models";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(
    z.object({ status: z.enum(maintenanceDispatchStatuses) })
  ).request(args, { params: ["dispatchId"] });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.resources.setMaintenanceDispatchStatus({
    dispatchId: input.params.dispatchId,
    status: input.data.status
  });
}
