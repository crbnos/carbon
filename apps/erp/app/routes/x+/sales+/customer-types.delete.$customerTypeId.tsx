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
import { deleteCustomerType } from "~/modules/sales/sales.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Types.View);
  const { customerTypeId } = params;
  if (!customerTypeId) throw notFound("customerTypeId not found");

  const customerType = await api.sales.getCustomerType({ customerTypeId });
  if (customerType.error) {
    throw redirect(
      `${path.to.customerTypes}?${getParams(request)}`,
      await flash(
        request,
        error(customerType.error, "Failed to get customer type")
      )
    );
  }

  return { customerType: customerType.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Sales.Types.Full);

  const { customerTypeId } = params;
  if (!customerTypeId) {
    throw redirect(
      `${path.to.customerTypes}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get an customer type id"))
    );
  }

  const { error: deleteTypeError } = await deleteCustomerType(
    client,
    customerTypeId
  );
  if (deleteTypeError) {
    throw redirect(
      `${path.to.customerTypes}?${getParams(request)}`,
      await flash(
        request,
        error(deleteTypeError, "Failed to delete customer type")
      )
    );
  }

  throw redirect(
    `${path.to.customerTypes}?${getParams(request)}`,
    await flash(request, success("Successfully deleted customer type"))
  );
}

export default function DeleteCustomerTypeRoute() {
  const { t } = useLingui();
  const { customerTypeId } = useParams();
  const { customerType } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.customerTypes);

  if (!customerTypeId) throw new Error("customerTypeId not found");

  return (
    <ConfirmDelete
      action={path.to.deleteCustomerType(customerTypeId)}
      name={customerType.name}
      text={t`Are you sure you want to delete the customer type: ${customerType.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
