// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { deleteAssemblyInstructionStepTool } from "~/modules/production/production.service";

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Production.Assemblies.Full
  );

  const { toolId } = params;
  if (!toolId) throw new Error("toolId is not found");

  const deleteTool = await deleteAssemblyInstructionStepTool(client, toolId);
  if (deleteTool.error) {
    return data(
      { success: false },
      await flash(request, error(deleteTool.error, "Failed to delete tool"))
    );
  }

  return data(
    { success: true },
    await flash(request, success("Successfully deleted tool"))
  );
}
