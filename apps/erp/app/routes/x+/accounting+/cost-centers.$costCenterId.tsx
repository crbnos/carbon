// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { costCenterValidator } from "~/modules/accounting/accounting.models";
import { upsertCostCenter } from "~/modules/accounting/accounting.service";
import { CostCenterForm } from "~/modules/accounting/ui/CostCenters";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.CostCenters.View
  );

  const { costCenterId } = params;
  if (!costCenterId) throw notFound("Cost Center ID was not found");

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

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, userId } = await authorize(
    request,
    Permissions.Accounting.CostCenters.Create
  );

  const formData = await request.formData();
  const validation = await validator(costCenterValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;
  if (!id) throw notFound("Cost Center ID was not found");

  const updateCostCenter = await upsertCostCenter(client, {
    id,
    ...d,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });

  if (updateCostCenter.error) {
    throw redirect(
      path.to.costCenters,
      await flash(
        request,
        error(updateCostCenter.error, "Failed to update cost center.")
      )
    );
  }

  throw redirect(
    path.to.costCenters,
    await flash(request, success("Cost center updated"))
  );
}

export default function CostCenterRoute() {
  const { costCenter } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  const initialValues = {
    id: costCenter.id,
    name: costCenter.name,
    parentCostCenterId: costCenter.parentCostCenterId ?? undefined,
    ownerId: costCenter.ownerId ?? "",
    ...getCustomFields(costCenter.customFields)
  };

  return (
    <CostCenterForm
      open={dialog.open}
      onClose={dialog.close}
      key={initialValues.id}
      initialValues={initialValues}
    />
  );
}
