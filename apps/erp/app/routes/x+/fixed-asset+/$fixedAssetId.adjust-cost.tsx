// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { fixedAssetAdjustCostValidator } from "~/modules/accounting/accounting.models";
import { invokeAssetTransfer } from "~/modules/accounting/accounting.service";
import { FixedAssetAdjustCostForm } from "~/modules/accounting/ui/FixedAssets";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Accounting.Assets.View
  );

  const { fixedAssetId } = params;
  if (!fixedAssetId) throw notFound("fixedAssetId not found");

  const [asset, accountDefaults, timeZone] = await Promise.all([
    api.accounting.getFixedAsset({ id: fixedAssetId }),
    api.accounting.getDefaultAccounts({}),
    getCompanyTimeZone(client, companyId)
  ]);
  if (asset.error) {
    throw redirect(
      path.to.fixedAssets,
      await flash(request, error(asset.error, "Failed to get fixed asset"))
    );
  }

  if (
    asset.data.status !== "Active" &&
    asset.data.status !== "Fully Depreciated"
  ) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(
        request,
        error(
          null,
          "Only an Active or Fully Depreciated asset's cost can be adjusted"
        )
      )
    );
  }

  const acquisitionCost = Number(asset.data.acquisitionCost);

  return {
    acquisitionCost,
    netBookValue: acquisitionCost - Number(asset.data.accumulatedDepreciation),
    hasLocation: Boolean(asset.data.locationId),
    initialValues: {
      amount: 0,
      // Retained Earnings unless the accountant picks the account the cost
      // was spent from this year.
      offsetAccountId: accountDefaults.data?.retainedEarningsAccount ?? "",
      locationId: asset.data.locationId ?? "",
      transferDate: datetime.today(timeZone).toString()
    }
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  // Recosting an asset puts a number of the user's own on the books.
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.Assets.Edit
  );

  const { fixedAssetId } = params;
  if (!fixedAssetId) throw notFound("fixedAssetId not found");

  const formData = await request.formData();
  const validation = await validator(fixedAssetAdjustCostValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { offsetAccountId, ...adjustment } = validation.data;

  const result = await invokeAssetTransfer(client, getDatabaseClient(), {
    type: "adjustCost",
    companyId,
    userId,
    fixedAssetId,
    ...adjustment,
    offsetAccountId: offsetAccountId || null
  });

  if (result.error) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(
        request,
        error(result.error, "Failed to adjust the asset's cost")
      )
    );
  }

  throw redirect(
    path.to.fixedAsset(fixedAssetId),
    await flash(request, success("Asset cost adjusted"))
  );
}

export default function AdjustFixedAssetCostRoute() {
  const { acquisitionCost, netBookValue, hasLocation, initialValues } =
    useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  return (
    <FixedAssetAdjustCostForm
      initialValues={initialValues}
      acquisitionCost={acquisitionCost}
      netBookValue={netBookValue}
      hasLocation={hasLocation}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
