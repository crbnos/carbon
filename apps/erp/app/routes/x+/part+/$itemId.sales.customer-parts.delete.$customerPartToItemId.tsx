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
import {
  deleteItemCustomerPart,
  getItemCustomerPart
} from "~/modules/items/items.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Parts.Full
  );
  const { itemId, customerPartToItemId } = params;
  if (!itemId) throw notFound("itemId not found");
  if (!customerPartToItemId) throw notFound("customerPartToItemId not found");

  const customerPart = await getItemCustomerPart(
    client,
    customerPartToItemId,
    companyId
  );
  if (customerPart.error) {
    throw redirect(
      path.to.partSales(itemId),
      await flash(
        request,
        error(customerPart.error, "Failed to get customer part")
      )
    );
  }

  return { customerPart: customerPart.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Parts.Parts.Full
  );

  const { itemId, customerPartToItemId } = params;
  if (!itemId) throw notFound("Could not find itemId");
  if (!customerPartToItemId)
    throw notFound("Could not find customerPartToItemId");

  const { error: deleteTypeError } = await deleteItemCustomerPart(
    client,
    customerPartToItemId,
    companyId
  );
  if (deleteTypeError) {
    throw redirect(
      path.to.partSales(itemId),
      await flash(
        request,
        error(deleteTypeError, "Failed to delete customer part")
      )
    );
  }

  throw redirect(
    path.to.partSales(itemId),
    await flash(request, success("Successfully deleted customer part"))
  );
}

export default function DeleteCustomerPartRoute() {
  const { t } = useLingui();
  const { itemId, customerPartToItemId } = useParams();
  const { customerPart } = useLoaderData<typeof loader>();

  if (!itemId) throw notFound("Could not find itemId");
  const dialog = useRouteDialog(path.to.partSales(itemId));

  if (!customerPart) return null;
  if (!customerPartToItemId)
    throw notFound("Could not find customerPartToItemId");

  return (
    <ConfirmDelete
      action={path.to.deleteCustomerPart(itemId, customerPartToItemId)}
      name={t`Customer Part`}
      text={t`Are you sure you want to delete the customer part for ${
        customerPart?.customer?.name ?? ""
      }? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
