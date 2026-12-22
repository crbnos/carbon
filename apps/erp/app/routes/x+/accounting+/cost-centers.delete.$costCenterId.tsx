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
import { deleteCostCenter } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.CostCenters.View
  );

  const { costCenterId } = params;
  if (!costCenterId) throw notFound("costCenterId not found");

  const costCenter = await api.accounting.getCostCenter({ costCenterId });
  if (costCenter.error) {
    throw redirect(
      path.to.costCenters,
      await flash(request, error(costCenter.error, "Failed to get cost center"))
    );
  }

  return {
    costCenter: costCenter.data
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { client } = await authorize(
    request,
    Permissions.Accounting.CostCenters.Full
  );

  const { costCenterId } = params;
  if (!costCenterId) {
    throw redirect(
      path.to.costCenters,
      await flash(request, error(null, "Failed to get cost center id"))
    );
  }

  const { error: deleteCostCenterError } = await deleteCostCenter(
    client,
    costCenterId
  );
  if (deleteCostCenterError) {
    throw redirect(
      path.to.costCenters,
      await flash(
        request,
        error(deleteCostCenterError, "Failed to delete cost center")
      )
    );
  }

  throw redirect(
    path.to.costCenters,
    await flash(request, success("Successfully deleted cost center"))
  );
}

export default function DeleteCostCenterRoute() {
  const { costCenterId } = useParams();
  const { costCenter } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog(path.to.costCenters);

  if (!costCenter) return null;
  if (!costCenterId) throw new Error("costCenterId is not found");

  return (
    <ConfirmDelete
      action={path.to.deleteCostCenter(costCenterId)}
      name={costCenter.name}
      text={`Are you sure you want to delete the cost center: ${costCenter.name}? This cannot be undone.`}
      isOpen={dialog.open}
      onCancel={dialog.close}
    />
  );
}
