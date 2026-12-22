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
import { materialDimensionValidator } from "~/modules/items/items.models";
import { upsertMaterialDimension } from "~/modules/items/items.service";
import MaterialDimensionForm from "~/modules/items/ui/MaterialDimensions/MaterialDimensionForm";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Dimensions.View);

  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialDimension = await api.items.getMaterialDimension({ id });

  if (materialDimension.data?.companyId === null) {
    throw redirect(
      path.to.materialDimensions,
      await flash(
        request,
        error(
          new Error("Access denied"),
          "Cannot edit global material dimension"
        )
      )
    );
  }

  return {
    materialDimension: materialDimension?.data ?? null
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Dimensions.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(materialDimensionValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateMaterialDimension = await upsertMaterialDimension(client, {
    id: id,
    companyId,
    ...validation.data
  });

  if (updateMaterialDimension.error) {
    return data(
      {},
      await flash(
        request,
        error(
          updateMaterialDimension.error,
          "Failed to update material dimension"
        )
      )
    );
  }

  throw redirect(
    `${path.to.materialDimensions}?${getParams(request)}`,
    await flash(request, success("Updated material grade"))
  );
}

export default function EditMaterialDimensionsRoute() {
  const { materialDimension } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: materialDimension?.id ?? undefined,
    name: materialDimension?.name ?? "",
    materialFormId: materialDimension?.materialFormId ?? ""
  };

  return (
    <MaterialDimensionForm
      key={initialValues.id}
      initialValues={initialValues}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
