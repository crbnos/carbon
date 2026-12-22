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
import { materialTypeValidator } from "~/modules/items/items.models";
import { upsertMaterialType } from "~/modules/items/items.service";
import MaterialTypeForm from "~/modules/items/ui/MaterialTypes/MaterialTypeForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Types.View);

  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialType = await api.items.getMaterialType({ id });

  if (materialType.data?.companyId === null) {
    throw redirect(
      path.to.materialTypes,
      await flash(
        request,
        error(new Error("Access denied"), "Cannot edit global material type")
      )
    );
  }

  return {
    materialType: materialType?.data ?? null
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Types.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(materialTypeValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateMaterialType = await upsertMaterialType(client, {
    id: id,
    companyId,
    ...validation.data
  });

  if (updateMaterialType.error) {
    return data(
      {},
      await flash(
        request,
        error(updateMaterialType.error, "Failed to update material type")
      )
    );
  }

  throw redirect(
    `${path.to.materialTypes}?${getParams(request)}`,
    await flash(request, success("Updated material type"))
  );
}

export default function EditMaterialTypesRoute() {
  const { materialType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: materialType?.id ?? undefined,
    name: materialType?.name ?? "",
    code: materialType?.code ?? "",
    materialSubstanceId: materialType?.materialSubstanceId ?? "",
    materialFormId: materialType?.materialFormId ?? ""
  };

  return (
    <MaterialTypeForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
