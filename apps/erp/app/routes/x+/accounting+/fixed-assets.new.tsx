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
import { fixedAssetValidator } from "~/modules/accounting/accounting.models";
import { insertFixedAsset } from "~/modules/accounting/accounting.service";
import { FixedAssetForm } from "~/modules/accounting/ui/FixedAssets";
import { path } from "~/utils/path";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.Assets.Create
  );

  const formData = await request.formData();
  const validation = await validator(fixedAssetValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...d } = validation.data;

  const result = await insertFixedAsset(client, {
    ...d,
    status: "Draft",
    companyId,
    createdBy: userId
  });

  if (result.error || !result.data) {
    return redirect(
      path.to.fixedAssets,
      await flash(request, error(result.error, "Failed to create fixed asset"))
    );
  }

  throw redirect(
    path.to.fixedAsset(result.data.id),
    await flash(request, success("Fixed asset created"))
  );
}

export default function NewFixedAssetRoute() {
  const dialog = useRouteDialog();

  const initialValues = {
    fixedAssetClassId: "",
    name: "",
    description: "",
    serialNumber: "",
    depreciationMethod: "Straight Line" as const,
    usefulLifeMonths: 60,
    residualValuePercent: 0
  };

  return (
    <FixedAssetForm
      open={dialog.open}
      onClose={dialog.close}
      initialValues={initialValues}
    />
  );
}
