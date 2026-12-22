// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useMount } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePanels } from "~/components/Layout";
import { productionRecordActionValidator } from "~/modules/production/production.models";
import { ProductionRecordView } from "~/modules/production/ui/Jobs";
import { path, requestReferrer } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Production.Jobs.View);

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  const result = await api.production.getProductionRecord({
    jobId,
    version: new URL(request.url).searchParams.get("version") ?? undefined
  });
  if (result.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.job(jobId),
      await flash(
        request,
        error(result.error, "Failed to load the production record")
      )
    );
  }

  return { data: result.data, jobId };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(productionRecordActionValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);

  if (input.data.intent === "review") {
    return api.production.reviewProductionRecord({
      jobId: input.params.jobId,
      correctionReason: input.data.correctionReason
    });
  }

  return api.production.confirmProductionRecord({
    jobId: input.params.jobId,
    recordId: input.data.recordId,
    snapshotHash: input.data.snapshotHash
  });
}

export default function ProductionRecordRoute() {
  const { data, jobId } = useLoaderData<typeof loader>();
  const { setIsExplorerCollapsed } = usePanels();

  useMount(() => {
    setIsExplorerCollapsed(true);
  });

  return <ProductionRecordView data={data} jobId={jobId} />;
}
