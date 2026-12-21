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
import { changeNoticeTypeValidator } from "~/modules/items/items.models";
import { upsertChangeNoticeType } from "~/modules/items/items.service";
import { ChangeNoticeTypeForm } from "~/modules/items/ui/ChangeNoticeTypes";
import { getParams, path, requestReferrer } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Parts.ChangeNoticeTypes.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.ChangeNoticeTypes.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(changeNoticeTypeValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const insert = await upsertChangeNoticeType(client, {
    name: validation.data.name,
    companyId,
    createdBy: userId
  });
  if (insert.error) {
    return modal
      ? insert
      : redirect(
          requestReferrer(request) ??
            `${path.to.changeNoticeTypes}?${getParams(request)}`,
          await flash(
            request,
            error(insert.error, "Failed to insert change notice category")
          )
        );
  }

  return modal
    ? insert
    : redirect(
        `${path.to.changeNoticeTypes}?${getParams(request)}`,
        await flash(request, success("Change notice category created"))
      );
}

export default function NewChangeNoticeTypeRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: ""
  };

  return (
    <ChangeNoticeTypeForm
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
