// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { fixedAssetPlaceInServiceValidator } from "~/modules/accounting/accounting.models";
import type { FixedAsset } from "~/modules/accounting/types";
import { FixedAssetPlaceInServiceForm } from "~/modules/accounting/ui/FixedAssets";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(fixedAssetPlaceInServiceValidator).request(
    args,
    { params: ["fixedAssetId"] }
  );
  if ("invalid" in input) return input.invalid;
  const { fixedAssetId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.accounting.placeFixedAssetInService({
    fixedAssetId,
    inServiceDate: input.data.inServiceDate
  });
  return respond(args.request, result).redirect(
    path.to.fixedAsset(fixedAssetId),
    { message: "Asset placed in service" }
  );
}

export default function FixedAssetPlaceInServiceRoute() {
  const dialog = useRouteDialog();
  const { fixedAssetId } = useParams();
  const routeData = useRouteData<{ asset: FixedAsset }>(
    path.to.fixedAsset(fixedAssetId!)
  );

  return (
    <FixedAssetPlaceInServiceForm
      acquisitionDate={routeData?.asset.acquisitionDate ?? null}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
