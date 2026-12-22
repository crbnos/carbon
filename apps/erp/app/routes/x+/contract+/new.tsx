// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import type { ContractBillingBasis } from "@carbon/database/contract-schedule";
import { suggestContractType } from "@carbon/database/contract-schedule";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { SetupFrame } from "~/components/Setup";
import { useCompanyToday, useUser } from "~/hooks";
import {
  customerContractValidator,
  projectContractTermDefaults
} from "~/modules/sales/sales.models";
import { getCustomerContractStatuses } from "~/modules/sales/sales.service";
import {
  ContractDetailsForm,
  ContractSetupSteps,
  ProjectContractDetailsForm
} from "~/modules/sales/ui/Contracts";
import { setCustomFields } from "~/utils/form";
import type { Handle } from "~/utils/handle";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const meta = newRecordMeta("Contract");

export const handle: Handle = {
  breadcrumb: (_params: unknown, data: unknown) => [
    (data as { billingBasis?: ContractBillingBasis } | undefined)
      ?.billingBasis === "Project"
      ? { breadcrumb: msg`Project Contracts`, to: path.to.projectContracts }
      : { breadcrumb: msg`Service Contracts`, to: path.to.contracts }
  ],
  to: path.to.contracts
};

/** `?basis=Project` starts a project contract, `?projectId=` with its
 *  project picked. A contract started from a customer (`?customerId=`) opens
 *  with that customer's currency and suggested type already filled in. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.ServiceContracts.Create
  );

  const searchParams = new URL(request.url).searchParams;
  const billingBasis: ContractBillingBasis =
    searchParams.get("basis") === "Project" ? "Project" : "Schedule";
  const requestedProjectId = searchParams.get("projectId");
  const project =
    billingBasis === "Project" && requestedProjectId
      ? await client
          .from("project")
          .select("id")
          .eq("id", requestedProjectId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null;
  const projectId = project?.data?.id ?? null;

  const customerId = searchParams.get("customerId");
  if (!customerId) {
    return {
      billingBasis,
      projectId,
      customerId: null,
      currencyCode: null,
      type: null
    };
  }

  const [customer, previous] = await Promise.all([
    client
      .from("customer")
      .select("currencyCode")
      .eq("id", customerId)
      .eq("companyId", companyId)
      .maybeSingle(),
    getCustomerContractStatuses(client, companyId, customerId)
  ]);
  if (!customer.data) {
    return {
      billingBasis,
      projectId,
      customerId: null,
      currencyCode: null,
      type: null
    };
  }

  return {
    billingBasis,
    projectId,
    customerId,
    currencyCode: customer.data.currencyCode,
    type: previous.data ? suggestContractType(previous.data) : null
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(customerContractValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.sales.createContract({
    ...input.data,
    customFields: input.formData
      ? setCustomFields(input.formData, { isCreate: true })
      : undefined
  });
  if (!result.data) {
    const listPath =
      input.data.billingBasis === "Project"
        ? path.to.projectContracts
        : path.to.contracts;
    return respond(args.request, result).redirect(listPath, {
      message: ""
    });
  }
  throw redirect(path.to.contractSetup(result.data.id, "products"));
}

export default function NewContractRoute() {
  const prefill = useLoaderData<typeof loader>();
  const { company, id: userId } = useUser();
  const companyToday = useCompanyToday();
  const currencyCode =
    prefill.currencyCode ?? company?.baseCurrencyCode ?? "USD";

  if (prefill.billingBasis === "Project") {
    return (
      <SetupFrame
        title={<Trans>New Project Contract</Trans>}
        step="details"
        steps={<ContractSetupSteps current="details" billingBasis="Project" />}
      >
        <ProjectContractDetailsForm
          initialValues={{
            id: undefined,
            customerContractId: undefined,
            name: "",
            customerId: prefill.customerId ?? "",
            projectId: prefill.projectId ?? undefined,
            // The person setting the contract up is usually the one who sold it.
            salesPersonId: userId,
            closeDate: companyToday,
            billingBasis: "Project",
            startDate: companyToday,
            endDate: undefined,
            renewalUplift: 0,
            billingFrequency: projectContractTermDefaults.billingFrequency,
            currencyCode
          }}
          action={path.to.newContract}
        />
      </SetupFrame>
    );
  }

  const initialValues = {
    id: undefined,
    customerContractId: undefined,
    name: "",
    contractType: prefill.type ?? undefined,
    customerId: prefill.customerId ?? "",
    // The person setting the contract up is usually the one who sold it.
    salesPersonId: userId,
    closeDate: companyToday,
    startDate: companyToday,
    duration: "12" as const,
    renewal: "End" as const,
    renewalUplift: 0,
    // What a new contract bills on until the Invoicing step says otherwise.
    billingFrequency: "Month" as const,
    billingAlignment: "Anniversary" as const,
    billingTiming: "Advance" as const,
    currencyCode
  };

  return (
    <SetupFrame
      title={<Trans>New Contract</Trans>}
      step="details"
      steps={<ContractSetupSteps current="details" />}
    >
      <ContractDetailsForm
        initialValues={initialValues}
        action={path.to.newContract}
      />
    </SetupFrame>
  );
}
