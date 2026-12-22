// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { assemblySubAssemblyNewValidator } from "~/modules/production/production.models";
import { makeAssemblySubAssembly } from "~/modules/production/production.service";
import { getDatabaseClient } from "~/services/database.server";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Production.Assemblies.Edit
  );

  const { id } = params;
  if (!id) throw notFound("id is not found");

  const validation = await validator(assemblySubAssemblyNewValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(validation.error, "Failed to make sub-assembly")
      )
    );
  }

  try {
    const headerId = await makeAssemblySubAssembly(getDatabaseClient(), {
      assemblyInstructionId: id,
      stepId: validation.data.stepId,
      companyId,
      userId
    });
    return { success: true, id: headerId };
  } catch (err) {
    return data(
      { success: false },
      await flash(
        request,
        error(
          err,
          err instanceof Error ? err.message : "Failed to make sub-assembly",
          { assemblyInstructionId: id, stepId: validation.data.stepId }
        )
      )
    );
  }
}
