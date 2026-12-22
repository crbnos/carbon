// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import { deleteFixedAssetClass } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.AssetClasses.View
  );

  const { assetClassId } = params;
  if (!assetClassId) throw notFound("assetClassId not found");

  const assetClass = await api.accounting.getFixedAssetClass({
    id: assetClassId
  });
  if (assetClass.error) {
    throw redirect(
      path.to.assetClasses,
      await flash(request, error(assetClass.error, "Failed to get asset class"))
    );
  }

  return { assetClass: assetClass.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Accounting.AssetClasses.Full
  );

  const { assetClassId } = params;
  if (!assetClassId) {
    throw redirect(
      path.to.assetClasses,
      await flash(request, error(null, "Failed to get asset class id"))
    );
  }

  const { error: deleteError } = await deleteFixedAssetClass(
    client,
    assetClassId
  );
  if (deleteError) {
    throw redirect(
      path.to.assetClasses,
      await flash(request, error(deleteError, "Failed to delete asset class"))
    );
  }

  throw redirect(
    path.to.assetClasses,
    await flash(request, success("Successfully deleted asset class"))
  );
}

export default function DeleteAssetClassRoute() {
  const { assetClassId } = useParams();
  const { assetClass } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.assetClasses);

  if (!assetClass) return null;
  if (!assetClassId) throw new Error("assetClassId is not found");

  return (
    <ConfirmDelete
      action={path.to.deleteAssetClass(assetClassId)}
      name={assetClass.name}
      text={`Are you sure you want to delete the asset class: ${assetClass.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
