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
import { data } from "react-router";
import { itemPostingGroupValidator } from "~/modules/items/items.models";
import { upsertItemPostingGroup } from "~/modules/items/items.service";
import { ItemPostingGroupForm } from "~/modules/items/ui/ItemPostingGroups";
import { setCustomFields } from "~/utils/form";
import { getParams, path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Parts.ItemGroups.Create);

  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Parts.ItemGroups.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") == "modal";

  const validation = await validator(itemPostingGroupValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...rest } = validation.data;

  const insertItemPostingGroup = await upsertItemPostingGroup(client, {
    ...rest,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });
  if (insertItemPostingGroup.error) {
    return data(
      {},
      await flash(
        request,
        error(insertItemPostingGroup.error, "Failed to insert item group")
      )
    );
  }

  const itemPostingGroupId = insertItemPostingGroup.data?.id;
  if (!itemPostingGroupId) {
    return data(
      {},
      await flash(request, error(null, "Failed to insert item group"))
    );
  }

  return modal
    ? data(insertItemPostingGroup, { status: 201 })
    : redirect(
        `${path.to.itemPostingGroups}?${getParams(request)}`,
        await flash(request, success("Item posting group created"))
      );
}

export default function NewItemPostingGroupsRoute() {
  const dialog = useRouteDialog();
  const initialValues = {
    name: "",
    description: ""
  };

  return (
    <ItemPostingGroupForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
