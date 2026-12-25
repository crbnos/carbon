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
import { deleteSupplierPart } from "~/modules/items/items.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Consumables.Full
  );

  const { supplierPartId } = params;
  if (!supplierPartId) throw notFound("supplierPartId not found");

  // whether it fires flips with Database type size, so tolerate both states
  const result = await client
    .from("supplierPart")
    .select("id, supplierId, supplier(name)")
    .eq("id", supplierPartId)
    .eq("companyId", companyId)
    .single();

  if (result.error || !result.data) {
    throw notFound("Supplier part not found");
  }

  return { supplierPart: result.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Consumables.Full
  );

  const { itemId, supplierPartId } = params;
  if (!itemId) throw notFound("Could not find itemId");
  if (!supplierPartId) throw notFound("Could not find supplierPartId");

  const { error: deleteError } = await deleteSupplierPart(
    client,
    supplierPartId,
    companyId
  );

  if (deleteError) {
    throw redirect(
      path.to.consumablePurchasing(itemId),
      await flash(request, error(deleteError, "Failed to delete supplier part"))
    );
  }

  throw redirect(
    path.to.consumablePurchasing(itemId),
    await flash(request, success("Supplier part deleted"))
  );
}

export default function DeleteConsumableSupplierRoute() {
  const { t } = useLingui();
  const { itemId, supplierPartId } = useParams();
  const { supplierPart } = useLoaderData<typeof loader>();

  if (!itemId) throw notFound("Could not find itemId");
  if (!supplierPartId) throw notFound("Could not find supplierPartId");

  const supplierName =
    (supplierPart?.supplier as { name?: string } | null)?.name ??
    t`this supplier`;

  const dialog = useRouteDialog(path.to.consumablePurchasing(itemId));

  return (
    <ConfirmDelete
      action={path.to.deleteConsumableSupplier(itemId, supplierPartId)}
      name={t`Supplier Part`}
      text={t`Are you sure you want to remove ${supplierName} as a supplier for this item? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
