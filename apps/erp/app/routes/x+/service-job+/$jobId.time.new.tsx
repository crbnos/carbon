// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useRouteDialog } from "@carbon/react";
import { isServiceJobLocked } from "@carbon/utils/service-job";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useCompanyToday, useRouteData, useUser } from "~/hooks";
import { serviceJobTimeValidator } from "~/modules/service/service.models";
import type { ServiceJobDetail } from "~/modules/service/types";
import ServiceJobTimeForm from "~/modules/service/ui/ServiceJob/ServiceJobTimeForm";
import { path } from "~/utils/path";

export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Service.Jobs.Edit);
  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(serviceJobTimeValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request, Permissions.Service.Jobs.Edit);
  return api.service.upsertServiceJobTime({
    ...input.data,
    id: undefined,
    serviceJobId: input.params.jobId
  });
}

export default function NewServiceJobTimeRoute() {
  const { jobId } = useParams();
  if (!jobId) throw new Error("Could not find jobId");
  const dialog = useRouteDialog(path.to.serviceJob(jobId));
  const user = useUser();
  const today = useCompanyToday();
  const routeData = useRouteData<{ job: ServiceJobDetail }>(
    path.to.serviceJob(jobId)
  );

  return (
    <ServiceJobTimeForm
      initialValues={{
        serviceJobId: jobId,
        employeeId: user.id,
        entryDate: today,
        hours: 1,
        billable: routeData?.job?.coverage === "Billable",
        note: ""
      }}
      isLocked={isServiceJobLocked(routeData?.job?.status)}
      open={dialog.open}
      onClose={dialog.close}
    />
  );
}
