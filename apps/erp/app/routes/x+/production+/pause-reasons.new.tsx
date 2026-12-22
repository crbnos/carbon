// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { pauseReasonValidator } from "~/modules/production/production.models";
import PauseReasonForm from "~/modules/production/ui/PauseReasons/PauseReasonForm";
import { setCustomFields } from "~/utils/form";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Production.PauseReasons.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(
    request,
    Permissions.Production.PauseReasons.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(pauseReasonValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const insertPauseReason = await api.production.createPauseReason({
    ...d,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertPauseReason.error) {
    return modal
      ? { data: null, error: { message: insertPauseReason.error.message } }
      : redirect(
          requestReferrer(request) ??
            `${path.to.pauseReasons}?${getParams(request)}`,
          await flash(
            request,
            error(insertPauseReason.error, "Failed to insert pause reason")
          )
        );
  }

  return modal
    ? { data: insertPauseReason.data, error: null }
    : redirect(
        `${path.to.pauseReasons}?${getParams(request)}`,
        await flash(request, success("Pause reason created"))
      );
}

export default function NewPauseReasonRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <PauseReasonForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
