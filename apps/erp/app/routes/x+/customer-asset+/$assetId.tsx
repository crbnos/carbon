// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { customerAssetUpdateValidator } from "~/modules/service/service.models";
import { getSalesReturnLinesByAsset } from "~/modules/service/service.service";
import { CustomerAssetPage } from "~/modules/service/ui/CustomerAssets";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Customer Assets`, to: path.to.customerAssets },
    (data) => data?.asset?.trackedEntity?.readableId
  )
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId } = await authorize(
    request,
    Permissions.Service.CustomerAssets.View
  );
  const { assetId } = params;
  if (!assetId) throw new Error("Could not find assetId");

  const [asset, serviceJobs, returnLines] = await Promise.all([
    api.service.getCustomerAsset({ id: assetId }),
    api.service.getServiceJobsByAsset({ customerAssetId: assetId }),
    getSalesReturnLinesByAsset(client, assetId, companyId)
  ]);

  if (asset.error) {
    throw redirect(
      path.to.customerAssets,
      await flash(request, error(asset.error, "Failed to load customer asset"))
    );
  }

  return {
    asset: asset.data,
    serviceJobs: serviceJobs.data ?? [],
    returnLines: returnLines.data ?? []
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["assetId"] });
  if ("invalid" in input) return input.invalid;
  const { assetId } = input.params;
  const formData = await args.request.formData();
  const { api } = await authorize(
    args.request,
    Permissions.Service.CustomerAssets.Edit
  );

  if (formData.get("intent") === "field") {
    if (formData.get("field") !== "notes") {
      return data(
        { success: false, error: { message: "Unknown field" } },
        { status: 400 }
      );
    }
    const value = formData.get("value");
    let notes: Json;
    try {
      notes = JSON.parse(typeof value === "string" ? value : "{}");
    } catch {
      return data(
        { success: false, error: { message: "Invalid notes" } },
        { status: 400 }
      );
    }
    const result = await api.service.updateCustomerAssetNotes({
      id: assetId,
      notes
    });
    if (result.error) {
      return data(
        { success: false, error: { message: result.error.message } },
        { status: 400 }
      );
    }
    return { success: true };
  }

  const validation = await validator(customerAssetUpdateValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await api.service.updateCustomerAsset({
    ...validation.data,
    id: assetId,
    customerLocationId: validation.data.customerLocationId ?? null,
    laborWarrantyEndDate: validation.data.laborWarrantyEndDate ?? null,
    partsWarrantyEndDate: validation.data.partsWarrantyEndDate ?? null
  });
  return respond(args.request, result).redirect(
    path.to.customerAsset(assetId),
    {
      message: "Updated customer asset"
    }
  );
}

export default function CustomerAssetRoute() {
  const { asset, serviceJobs, returnLines } = useLoaderData<typeof loader>();

  return (
    <CustomerAssetPage
      key={asset.id}
      asset={asset}
      serviceJobs={serviceJobs}
      returnLines={returnLines}
    />
  );
}
