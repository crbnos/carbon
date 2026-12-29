// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { pauseReasonValidator } from "~/modules/production/production.models";
import PauseReasonForm from "~/modules/production/ui/PauseReasons/PauseReasonForm";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Production.PauseReasons.View
  );

  const { pauseReasonId } = params;
  if (!pauseReasonId) throw notFound("pauseReasonId not found");

  const pauseReason = await api.production.getPauseReason({ pauseReasonId });

  if (pauseReason.error) {
    throw redirect(
      path.to.pauseReasons,
      await flash(
        request,
        error(pauseReason.error, "Failed to get pause reason")
      )
    );
  }

  return {
    pauseReason: pauseReason.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(
    request,
    Permissions.Production.PauseReasons.Edit
  );

  const formData = await request.formData();
  const validation = await validator(pauseReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw new Error("id not found");

  const updatePauseReason = await api.production.updatePauseReason({
    id,
    ...d,
    customFields: setCustomFields(formData)
  });

  if (updatePauseReason.error) {
    return data(
      {},
      await flash(
        request,
        error(updatePauseReason.error, "Failed to update pause reason")
      )
    );
  }

  throw redirect(
    path.to.pauseReasons,
    await flash(request, success("Updated pause reason"))
  );
}

export default function EditPauseReasonRoute() {
  const { pauseReason } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: pauseReason.id ?? undefined,
    name: pauseReason.name ?? "",
    ...getCustomFields(pauseReason.customFields)
  };

  return (
    <PauseReasonForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
