// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { assemblyInstructionStepStatusValidator } from "~/modules/production/production.models";
import { updateAssemblyInstructionStepStatus } from "~/modules/production/production.service";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Production.Assemblies.Edit
  );

  const { stepId } = params;
  if (!stepId) throw new Error("stepId is not found");

  const validation = await validator(
    assemblyInstructionStepStatusValidator
  ).validate(await request.formData());

  if (validation.error) {
    return validationError(validation.error);
  }

  const update = await updateAssemblyInstructionStepStatus(client, stepId, {
    status: validation.data.status,
    updatedBy: userId
  });

  if (update.error) {
    return data(
      { success: false },
      await flash(request, error(update.error, "Failed to update step status"))
    );
  }

  return { success: true };
}
