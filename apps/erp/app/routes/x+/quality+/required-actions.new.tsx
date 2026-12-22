// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { requiredActionValidator } from "~/modules/quality/quality.models";
import { upsertRequiredAction } from "~/modules/quality/quality.service";
import { RequiredActionForm } from "~/modules/quality/ui/RequiredActions";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Quality.ActionTypes.Create
  );

  const formData = await request.formData();
  const validation = await validator(requiredActionValidator).validate(
    formData
  );

  if (validation.error) {
    return { success: false, message: "Invalid form data" };
  }

  const { name, active } = validation.data;

  const createResult = await upsertRequiredAction(client, {
    name,
    active: active ?? true,
    companyId,
    createdBy: userId
  });

  if (createResult.error) {
    return redirect(
      path.to.requiredActions,
      await flash(
        request,
        error(createResult.error, "Failed to create required action")
      )
    );
  }

  return redirect(
    path.to.requiredActions,
    await flash(request, success("Required action created successfully"))
  );
}

export default function NewRequiredActionRoute() {
  const dialog = useRouteDialog(path.to.requiredActions);

  return (
    <RequiredActionForm
      type="modal"
      initialValues={{
        name: "",
        active: true
      }}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
