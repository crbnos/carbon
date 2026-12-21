// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data, useSearchParams } from "react-router";
import { costCenterValidator } from "~/modules/accounting/accounting.models";
import { upsertCostCenter } from "~/modules/accounting/accounting.service";
import { CostCenterForm } from "~/modules/accounting/ui/CostCenters";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.CostCenters.Create
  );

  const formData = await request.formData();
  const modal = formData.get("type") === "modal";

  const validation = await validator(costCenterValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id, ...d } = validation.data;

  const createCostCenter = await upsertCostCenter(client, {
    ...d,
    companyId,
    createdBy: userId,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  if (createCostCenter.error) {
    return modal
      ? data(
          createCostCenter,
          await flash(
            request,
            error(createCostCenter.error, "Failed to insert cost center")
          )
        )
      : redirect(
          path.to.costCenters,
          await flash(
            request,
            error(createCostCenter.error, "Failed to create cost center.")
          )
        );
  }

  return modal
    ? data(createCostCenter, { status: 201 })
    : redirect(
        path.to.costCenters,
        await flash(request, success("Cost center created"))
      );
}

export default function NewCostCenterRoute() {
  const dialog = useRouteDialog();
  const [searchParams] = useSearchParams();
  const parentCostCenterId =
    searchParams.get("parentCostCenterId") ?? undefined;

  const initialValues = {
    name: "",
    parentCostCenterId,
    ownerId: ""
  };

  return (
    <CostCenterForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
