// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteMaterialType } from "~/modules/items/items.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Types.View);
  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialType = await api.items.getMaterialType({ id });
  if (materialType.error) {
    throw redirect(
      path.to.materialTypes,
      await flash(
        request,
        error(materialType.error, "Failed to get material type")
      )
    );
  }

  return { materialType: materialType.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Parts.Types.Full);

  const { id } = params;
  if (!id) {
    throw redirect(
      path.to.materialTypes,
      await flash(request, error(null, "Failed to get a material type id"))
    );
  }

  const { error: deleteTypeError } = await deleteMaterialType(client, id);
  if (deleteTypeError) {
    throw redirect(
      `${path.to.materialTypes}?${getParams(request)}`,
      await flash(
        request,
        error(deleteTypeError, "Failed to delete material type")
      )
    );
  }

  throw redirect(
    path.to.materialTypes,
    await flash(request, success("Successfully deleted material type"))
  );
}

export default function DeleteMaterialTypeRoute() {
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const { materialType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  const { t } = useLingui();

  if (!materialType) return null;

  return (
    <ConfirmDelete
      action={path.to.deleteMaterialType(id)}
      name={materialType.name}
      text={t`Are you sure you want to delete the material type: ${materialType.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
