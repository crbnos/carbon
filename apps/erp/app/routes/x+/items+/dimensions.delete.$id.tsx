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
import { deleteMaterialDimension } from "~/modules/items/items.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Dimensions.View);
  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialDimension = await api.items.getMaterialDimension({ id });
  if (materialDimension.error) {
    throw redirect(
      path.to.materialDimensions,
      await flash(
        request,
        error(materialDimension.error, "Failed to get material dimension")
      )
    );
  }

  return { materialDimension: materialDimension.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Parts.Dimensions.Full
  );

  const { id } = params;
  if (!id) {
    throw redirect(
      path.to.materialDimensions,
      await flash(
        request,
        error(null, "Failed to get an material dimension id")
      )
    );
  }

  const { error: deleteTypeError } = await deleteMaterialDimension(client, id);
  if (deleteTypeError) {
    throw redirect(
      `${path.to.materialDimensions}?${getParams(request)}`,
      await flash(
        request,
        error(deleteTypeError, "Failed to delete material dimension")
      )
    );
  }

  throw redirect(
    path.to.materialDimensions,
    await flash(request, success("Successfully deleted material dimension"))
  );
}

export default function DeleteMaterialDimensionRoute() {
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const { materialDimension } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  const { t } = useLingui();

  if (!materialDimension) return null;

  return (
    <ConfirmDelete
      action={path.to.deleteMaterialDimension(id)}
      name={materialDimension.name}
      text={t`Are you sure you want to delete the material dimension: ${materialDimension.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
