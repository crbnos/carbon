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
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { requiredActionValidator } from "~/modules/quality/quality.models";
import { upsertRequiredAction } from "~/modules/quality/quality.service";
import { RequiredActionForm } from "~/modules/quality/ui/RequiredActions";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { id } = params;
  if (!id) throw new Error("Required action ID is required");

  const { api } = await authorize(
    request,
    Permissions.Quality.ActionTypes.View
  );

  const result = await api.quality.getRequiredAction({ requiredActionId: id });
  if (!result.data) {
    return redirect(
      path.to.requiredActions,
      await flash(request, error(result.error, "Required action not found"))
    );
  }

  return { requiredAction: result.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) throw new Error("Required action ID is required");

  const { client, userId } = await authorize(
    request,
    Permissions.Quality.ActionTypes.Edit
  );

  const formData = await request.formData();
  const validation = await validator(requiredActionValidator).validate(
    formData
  );

  if (validation.error) {
    return { success: false, message: "Invalid form data" };
  }

  const { name, active } = validation.data;

  const updateResult = await upsertRequiredAction(client, {
    id,
    name,
    active: active ?? true,
    updatedBy: userId
  });

  if (updateResult.error) {
    return redirect(
      path.to.requiredActions,
      await flash(
        request,
        error(updateResult.error, "Failed to update required action")
      )
    );
  }

  return redirect(
    path.to.requiredActions,
    await flash(request, success("Required action updated successfully"))
  );
}

export default function EditRequiredActionRoute() {
  const { requiredAction } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.requiredActions);

  return (
    <RequiredActionForm
      type="modal"
      initialValues={requiredAction}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
