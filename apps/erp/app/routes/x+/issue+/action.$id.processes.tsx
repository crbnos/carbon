// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import { updateIssueActionProcesses } from "~/modules/quality/quality.service";

const updateProcessesSchema = z.object({
  id: z.string(),
  processIds: z.array(z.string()).optional()
});

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, userId, companyId } = await authorize(
    request,
    Permissions.Quality.Issues.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const body = await request.json();
  const validated = updateProcessesSchema.safeParse(body);

  if (!validated.success) {
    return data({ error: "Invalid request data" }, { status: 400 });
  }

  const { processIds = [] } = validated.data;

  const updateProcesses = await updateIssueActionProcesses(client, {
    actionTaskId: id,
    processIds,
    companyId,
    createdBy: userId
  });

  if (updateProcesses.error) {
    return data({ error: updateProcesses.error.message }, { status: 400 });
  }

  return { success: true };
}
