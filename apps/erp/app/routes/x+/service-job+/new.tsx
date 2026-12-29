// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { msg } from "@lingui/core/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { NewRecordPage } from "~/components/NewRecordPage";
import { serviceJobValidator } from "~/modules/service/service.models";
import { getServiceJobUnits } from "~/modules/service/service.service";
import ServiceJobForm from "~/modules/service/ui/ServiceJob/ServiceJobForm";
import { getUserDefaults } from "~/modules/users/users.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

const logger = getLogger("erp", "service");

export const handle: Handle = {
  breadcrumb: msg`Jobs`,
  to: path.to.serviceJobs
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Service.Jobs.Create
  );

  const searchParams = new URL(request.url).searchParams;

  // Read as the system: a service user picks a rented unit without rental
  // agreement access.
  const [units, defaults] = await Promise.all([
    getServiceJobUnits(getCarbonServiceRole(), companyId),
    getUserDefaults(client, userId, companyId)
  ]);
  if (units.error) {
    logger.error("Failed to load the service job units", {
      companyId,
      error: units.error
    });
    throw new Response("Failed to load the customer assets", { status: 500 });
  }

  return {
    units: units.data,
    defaultLocationId: defaults.data?.locationId ?? undefined,
    customerId: searchParams.get("customerId") ?? undefined,
    customerAssetId: searchParams.get("customerAssetId") ?? undefined,
    rentalAgreementLineId:
      searchParams.get("rentalAgreementLineId") ?? undefined
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(serviceJobValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(
    args.request,
    Permissions.Service.Jobs.Create
  );
  const result = await api.service.createServiceJob(input.data);
  return respond(args.request, result).redirect(
    result.data ? path.to.serviceJob(result.data.id) : path.to.serviceJobs,
    { message: "Created service job" }
  );
}

export default function NewServiceJobRoute() {
  const {
    units,
    defaultLocationId,
    customerId,
    customerAssetId,
    rentalAgreementLineId
  } = useLoaderData<typeof loader>();

  const initialValues = {
    customerId: customerId ?? "",
    customerAssetId,
    rentalAgreementLineId,
    locationId: defaultLocationId ?? "",
    workSite: "Depot" as const,
    billingMethod: "Time and Materials" as const,
    priority: "Medium" as const
  };

  return (
    <NewRecordPage>
      <ServiceJobForm initialValues={initialValues} units={units} />
    </NewRecordPage>
  );
}
