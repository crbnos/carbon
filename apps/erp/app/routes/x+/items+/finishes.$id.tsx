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
import { materialFinishValidator } from "~/modules/items/items.models";
import { upsertMaterialFinish } from "~/modules/items/items.service";
import MaterialFinishForm from "~/modules/items/ui/MaterialFinishes/MaterialFinishForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Finishes.View);

  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialFinish = await api.items.getMaterialFinish({ id });

  if (materialFinish.data?.companyId === null) {
    throw redirect(
      path.to.materialFinishes,
      await flash(
        request,
        error(new Error("Access denied"), "Cannot edit global material finish")
      )
    );
  }

  return {
    materialFinish: materialFinish?.data ?? null
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Finishes.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(materialFinishValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateMaterialFinish = await upsertMaterialFinish(client, {
    id: id,
    companyId,
    ...validation.data
  });

  if (updateMaterialFinish.error) {
    return data(
      {},
      await flash(
        request,
        error(updateMaterialFinish.error, "Failed to update material finish")
      )
    );
  }

  throw redirect(
    `${path.to.materialFinishes}?${getParams(request)}`,
    await flash(request, success("Updated material grade"))
  );
}

export default function EditMaterialFinishsRoute() {
  const { materialFinish } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: materialFinish?.id ?? undefined,
    name: materialFinish?.name ?? "",
    materialSubstanceId: materialFinish?.materialSubstanceId ?? ""
  };

  return (
    <MaterialFinishForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
