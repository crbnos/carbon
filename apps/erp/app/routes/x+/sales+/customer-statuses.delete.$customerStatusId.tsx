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
import { deleteCustomerStatus } from "~/modules/sales/sales.service";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Sales.Statuses.View);
  const { customerStatusId } = params;
  if (!customerStatusId) throw notFound("customerStatusId not found");

  const customerStatus = await api.sales.getCustomerStatus({
    customerStatusId
  });
  if (customerStatus.error) {
    throw redirect(
      `${path.to.customerStatuses}?${getParams(request)}`,
      await flash(
        request,
        error(customerStatus.error, "Failed to get customer status")
      )
    );
  }

  return { customerStatus: customerStatus.data };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(request, Permissions.Sales.Statuses.Full);

  const { customerStatusId } = params;
  if (!customerStatusId) {
    throw redirect(
      `${path.to.customerStatuses}?${getParams(request)}`,
      await flash(request, error(null, "Failed to get an customer status id"))
    );
  }

  const { error: deleteStatusError } = await deleteCustomerStatus(
    client,
    customerStatusId
  );
  if (deleteStatusError) {
    throw redirect(
      `${path.to.customerStatuses}?${getParams(request)}`,
      await flash(
        request,
        error(deleteStatusError, "Failed to delete customer status")
      )
    );
  }

  throw redirect(
    `${path.to.customerStatuses}?${getParams(request)}`,
    await flash(request, success("Successfully deleted customer status"))
  );
}

export default function DeleteCustomerStatusRoute() {
  const { t } = useLingui();
  const { customerStatusId } = useParams();
  const { customerStatus } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.customerStatuses);

  if (!customerStatus) return null;
  if (!customerStatusId) throw notFound("customerStatusId not found");

  return (
    <ConfirmDelete
      action={path.to.deleteCustomerStatus(customerStatusId)}
      name={customerStatus.name}
      text={t`Are you sure you want to delete the customer status: ${customerStatus.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
