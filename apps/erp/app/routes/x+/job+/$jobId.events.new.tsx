// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { productionEventValidator } from "~/modules/production/production.models";
import { ProductionEventForm } from "~/modules/production/ui/Jobs";
import { getParams, path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Production.Jobs.Create);

  const { jobId } = params;
  if (!jobId) throw notFound("jobId not found");

  const jobOperations = await api.production.getJobOperations({ jobId });

  const operationOptions =
    jobOperations.data?.rows?.map((operation) => ({
      label: operation.description ?? "",
      value: operation.id,
      processId: operation.processId
    })) ?? [];

  return { operationOptions };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(productionEventValidator).request(args, {
    params: ["jobId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.production.createProductionEvent(input.data);
  const postingError = result.data?.postingError;
  return respond(
    args.request,
    postingError
      ? {
          error: {
            message: `Production event created, but no journal entry was posted: ${postingError}`
          }
        }
      : result
  ).redirect(
    result.error
      ? `${new URL(args.request.url).pathname}?${getParams(args.request)}`
      : `${path.to.jobProductionEvents(input.params.jobId)}?${getParams(args.request)}`,
    { message: "Production event created" }
  );
}

export default function NewProductionEventRoute() {
  const { operationOptions } = useLoaderData<typeof loader>();
  const initialValues = {
    type: "Labor" as const,
    jobOperationId: "",
    startTime: new Date(new Date().setHours(8, 0, 0, 0)).toISOString(),
    employeeId: "",
    workCenterId: "",
    notes: "",
    pauseReasonId: undefined
  };

  return (
    <ProductionEventForm
      initialValues={initialValues}
      operationOptions={operationOptions ?? []}
    />
  );
}
