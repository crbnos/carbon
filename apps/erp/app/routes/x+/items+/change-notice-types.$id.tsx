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
import { changeNoticeTypeValidator } from "~/modules/items/items.models";
import { upsertChangeNoticeType } from "~/modules/items/items.service";
import { ChangeNoticeTypeForm } from "~/modules/items/ui/ChangeNoticeTypes";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Parts.ChangeNoticeTypes.View
  );

  const { id } = params;
  if (!id) throw notFound("id not found");

  const changeNoticeType = await api.items.getChangeNoticeType({ id });

  if (changeNoticeType.error) {
    throw redirect(
      path.to.changeNoticeTypes,
      await flash(
        request,
        error(changeNoticeType.error, "Failed to get change notice category")
      )
    );
  }

  return {
    changeNoticeType: changeNoticeType.data
  };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.ChangeNoticeTypes.Edit
  );

  const formData = await request.formData();
  const validation = await validator(changeNoticeTypeValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw new Error("id not found");

  const update = await upsertChangeNoticeType(client, {
    id,
    ...d,
    companyId,
    updatedBy: userId
  });

  if (update.error) {
    return data(
      {},
      await flash(
        request,
        error(update.error, "Failed to update change notice category")
      )
    );
  }

  throw redirect(
    path.to.changeNoticeTypes,
    await flash(request, success("Updated change notice category"))
  );
}

export default function EditChangeNoticeTypeRoute() {
  const { changeNoticeType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: changeNoticeType.id ?? undefined,
    name: changeNoticeType.name ?? ""
  };

  return (
    <ChangeNoticeTypeForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
