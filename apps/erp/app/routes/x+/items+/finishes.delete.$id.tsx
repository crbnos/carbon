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
import { deleteMaterialFinish } from "~/modules/items/items.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Parts.Finishes.View);
  const { id } = params;
  if (!id) throw notFound("id not found");

  const materialFinish = await api.items.getMaterialFinish({ id });
  if (materialFinish.error) {
    throw redirect(
      path.to.materialFinishes,
      await flash(
        request,
        error(materialFinish.error, "Failed to get material finish")
      )
    );
  }

  return { materialFinish: materialFinish.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Parts.Finishes.Full);

  const { id } = params;
  if (!id) {
    throw redirect(
      path.to.materialFinishes,
      await flash(request, error(null, "Failed to get an material finish id"))
    );
  }

  const { error: deleteTypeError } = await deleteMaterialFinish(client, id);
  if (deleteTypeError) {
    throw redirect(
      `${path.to.materialFinishes}?${getParams(request)}`,
      await flash(
        request,
        error(deleteTypeError, "Failed to delete material finish")
      )
    );
  }

  throw redirect(
    path.to.materialFinishes,
    await flash(request, success("Successfully deleted material finish"))
  );
}

export default function DeleteMaterialFinishRoute() {
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const { materialFinish } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();
  const { t } = useLingui();

  if (!materialFinish) return null;

  return (
    <ConfirmDelete
      action={path.to.deleteMaterialFinish(id)}
      name={materialFinish.name}
      text={t`Are you sure you want to delete the material finish: ${materialFinish.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
