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
import { deleteCustomerItemPriceOverride } from "~/modules/sales/sales.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.PriceLists.View);

  const { overrideId } = params;
  if (!overrideId) throw notFound("overrideId not found");

  const override = await api.sales.getCustomerItemPriceOverrideById({
    id: overrideId
  });

  if (override.error) {
    throw redirect(
      `${path.to.salesPriceList}?${getParams(request)}`,
      await flash(
        request,
        error(override.error, "Failed to get price override")
      )
    );
  }

  return { override: override.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.PriceLists.Full
  );

  const { overrideId } = params;
  if (!overrideId) {
    throw redirect(
      path.to.salesPriceList,
      await flash(request, error(null, "Failed to get price override id"))
    );
  }

  const { error: deleteError } = await deleteCustomerItemPriceOverride(
    client,
    overrideId,
    companyId
  );

  if (deleteError) {
    throw redirect(
      path.to.salesPriceList,
      await flash(
        request,
        error(deleteError, "Failed to delete price override")
      )
    );
  }

  throw redirect(
    path.to.salesPriceList,
    await flash(request, success("Price override deleted"))
  );
}

export default function DeletePriceOverrideRoute() {
  const { overrideId } = useParams();
  const { override } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.salesPriceList);

  const { t } = useLingui();

  if (!override) return null;
  if (!overrideId) throw notFound("overrideId not found");

  const name = override.item?.name
    ? `${override.item.name} override`
    : "price override";

  return (
    <ConfirmDelete
      action={path.to.deletePriceOverride(overrideId)}
      name={name}
      text={t`Are you sure you want to remove this item from the price list? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
