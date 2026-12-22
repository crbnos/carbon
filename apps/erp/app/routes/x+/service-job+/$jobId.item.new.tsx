// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { isServiceJobLocked } from "@carbon/utils/service-job";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { serviceJobItemValidator } from "~/modules/service/service.models";
import type { ServiceJobDetail } from "~/modules/service/types";
import ServiceJobChargeForm from "~/modules/service/ui/ServiceJob/ServiceJobChargeForm";
import { path } from "~/utils/path";

/** The posted lines the charge's cost can be linked to. */
export async function loader(args: LoaderFunctionArgs) {
  const { jobId } = args.params;
  if (!jobId) throw new Error("Could not find jobId");
  const { api } = await authorize(args.request, Permissions.Service.Jobs.Edit);
  const result = await api.service.getLinkableCostLines({
    serviceJobId: jobId
  });
  return result.data ?? { lines: [], coverageAccount: null };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(serviceJobItemValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request, Permissions.Service.Jobs.Edit);
  return api.service.upsertServiceJobCharge({
    ...input.data,
    id: undefined,
    serviceJobId: input.params.jobId
  });
}

export default function NewServiceJobChargeRoute() {
  const { jobId } = useParams();
  if (!jobId) throw new Error("Could not find jobId");
  const dialog = useRouteDialog(path.to.serviceJob(jobId));
  const { lines, coverageAccount } = useLoaderData<typeof loader>();
  const routeData = useRouteData<{ job: ServiceJobDetail }>(
    path.to.serviceJob(jobId)
  );

  return (
    <ServiceJobChargeForm
      initialValues={{
        serviceJobId: jobId,
        itemId: "",
        description: "",
        quantity: 1,
        unitPrice: 0,
        billable: routeData?.job?.coverage === "Billable"
      }}
      costLines={lines}
      coverageAccount={coverageAccount}
      isLocked={isServiceJobLocked(routeData?.job?.status)}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
