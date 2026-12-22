// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { assemblyUnitValidator } from "~/modules/production/production.models";
import { upsertAssemblyUnit } from "~/modules/production/production.service";

/**
 * Edit an authored subassembly unit in place — rename and/or change which parts
 * it groups. Membership feeds the motion planner, so applying a change requires
 * re-running motion planning (the editor nudges the user after saving).
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Production.Assemblies.Edit
  );

  const { unitId } = params;
  if (!unitId) throw new Error("unitId is not found");

  const validation = await validator(assemblyUnitValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(validation.error, "Failed to update component group")
      )
    );
  }

  // The URL param is the source of truth for which unit is edited.
  const { id: _id, ...rest } = validation.data;

  const update = await upsertAssemblyUnit(client, {
    ...rest,
    id: unitId,
    companyId,
    createdBy: userId,
    updatedBy: userId
  });
  if (update.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(update.error, "Failed to update component group")
      )
    );
  }

  return { success: true, id: update.data?.id };
}
