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
import { fixedAssetAttachJobValidator } from "~/modules/accounting/accounting.models";
import { invokeAssetTransfer } from "~/modules/accounting/accounting.service";
import { FixedAssetAttachJobForm } from "~/modules/accounting/ui/FixedAssets";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Accounting.Assets.View
  );

  const { fixedAssetId } = params;
  if (!fixedAssetId) throw notFound("fixedAssetId not found");

  const asset = await api.accounting.getFixedAsset({ id: fixedAssetId });
  if (asset.error) {
    throw redirect(
      path.to.fixedAssets,
      await flash(request, error(asset.error, "Failed to get fixed asset"))
    );
  }

  const assetClass = asset.data.fixedAssetClass as {
    isConstructionInProgress: boolean;
  } | null;

  if (
    !assetClass?.isConstructionInProgress ||
    (asset.data.status !== "Draft" &&
      asset.data.status !== "Under Construction")
  ) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(
        request,
        error(null, "A job can only be attached to an asset under construction")
      )
    );
  }

  // The jobs the function accepts: open, not for a sales order, not
  // consuming to a project, and not already building an asset. There is no
  // production service for this shape, so the filter lives here.
  const jobs = await client
    .from("job")
    .select(
      "id, jobId, quantity, item!job_itemId_fkey(readableIdWithRevision, name)"
    )
    .eq("companyId", companyId)
    .is("salesOrderLineId", null)
    .is("fixedAssetClassId", null)
    .is("fixedAssetId", null)
    .eq("consumeToProject", false)
    .not("status", "in", "(Completed,Cancelled,Closed)")
    .order("jobId");

  if (jobs.error) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(request, error(jobs.error, "Failed to load jobs"))
    );
  }

  return {
    jobs: jobs.data.map((job) => {
      const item = job.item as {
        readableIdWithRevision: string | null;
        name: string;
      } | null;
      return {
        value: job.id,
        label: job.jobId,
        helper: item
          ? [item.readableIdWithRevision, item.name].filter(Boolean).join(" · ")
          : undefined
      };
    })
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Accounting.Assets.Create
  );

  const { fixedAssetId } = params;
  if (!fixedAssetId) throw notFound("fixedAssetId not found");

  const formData = await request.formData();
  const validation = await validator(fixedAssetAttachJobValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const result = await invokeAssetTransfer(client, getDatabaseClient(), {
    type: "attachJob",
    companyId,
    userId,
    fixedAssetId,
    jobId: validation.data.jobId
  });

  if (result.error) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(request, error(result.error, "Failed to attach the job"))
    );
  }

  throw redirect(
    path.to.fixedAsset(fixedAssetId),
    await flash(request, success("Job attached"))
  );
}

export default function AttachJobToFixedAssetRoute() {
  const { jobs } = useLoaderData<typeof loader>();
  const dialog = useRouteDialog();

  return (
    <FixedAssetAttachJobForm
      jobs={jobs}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
