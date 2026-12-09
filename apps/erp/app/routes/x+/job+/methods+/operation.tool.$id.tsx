// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { operationToolValidator } from "~/modules/shared/shared.models";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(request, { "production.jobs": "Edit" });

  const { id } = params;
  if (!id) {
    return { success: false, message: "Invalid operation tool id" };
  }

  const formData = await request.formData();
  const validation = await validator(operationToolValidator).validate(formData);

  if (validation.error) {
    return { success: false, message: "Invalid form data" };
  }

  // Tool↔step links are managed by the step editor (jobOperationStepTool route), so this
  // edit deliberately leaves them untouched.
  const update = await api.production.updateJobOperationTool({
    ...validation.data,
    id
  });
  if (update.error) {
    return data(
      { id: null },
      await flash(
        request,
        error(update.error, "Failed to update job operation tool")
      )
    );
  }

  return data(
    { id: update.data.id },
    await flash(request, success("Job operation tool updated"))
  );
}
