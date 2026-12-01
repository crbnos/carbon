// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { round } from "@carbon/database/precision";
import { TiptapText } from "@carbon/files/markdown";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useRouteData } from "~/hooks";
import {
  contractDurationOf,
  customerContractValidator,
  projectContractTermDefaults
} from "~/modules/sales/sales.models";
import type { ContractRouteData } from "~/modules/sales/ui/Contracts";
import {
  ContractDetailsForm,
  ProjectContractDetailsForm
} from "~/modules/sales/ui/Contracts";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

/** Saves a Draft's details from setup step 1 and moves on to Services (Lines
 *  on a project contract). A
 *  different customer brings its own invoicing defaults: the bill-to,
 *  contact, addresses and payment terms of the old one would be wrong. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(customerContractValidator).request(args, {
    params: ["id"]
  });
  if ("invalid" in input) return input.invalid;
  const { id } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.sales.updateContractTerms({
    ...input.data,
    id,
    customFields: input.formData ? setCustomFields(input.formData) : undefined
  });
  if (!result.data) {
    return respond(args.request, result).redirect(
      result.error?.category === "notFound"
        ? path.to.contracts
        : path.to.contractSetup(id, "details"),
      { message: "" }
    );
  }
  throw redirect(path.to.contractSetup(id, "products"));
}

export default function ContractSetupDetailsRoute() {
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  const routeData = useRouteData<ContractRouteData>(path.to.contract(id));
  if (!routeData) return null;
  const { contract } = routeData;
  // A CHECK keeps Manual off a contract; this narrows the DB enum's type.
  const invoiceAutomation =
    contract.invoiceAutomation === "Manual"
      ? undefined
      : (contract.invoiceAutomation ?? undefined);

  if (contract.billingBasis === "Project") {
    return (
      <ProjectContractDetailsForm
        key={contract.updatedAt ?? id}
        action={path.to.contractSetup(id, "details")}
        initialValues={{
          id,
          customerContractId: contract.customerContractId ?? undefined,
          name: contract.name ?? "",
          customerId: contract.customerId ?? "",
          invoiceCustomerId: contract.invoiceCustomerId ?? undefined,
          invoiceCustomerContactId:
            contract.invoiceCustomerContactId ?? undefined,
          invoiceCustomerLocationId:
            contract.invoiceCustomerLocationId ?? undefined,
          shipToCustomerLocationId:
            contract.shipToCustomerLocationId ?? undefined,
          salesPersonId: contract.salesPersonId ?? undefined,
          projectId: contract.projectId ?? undefined,
          customerReference: contract.customerReference ?? undefined,
          closeDate: contract.closeDate ?? "",
          billingBasis: "Project",
          startDate: contract.startDate ?? "",
          endDate: contract.endDate ?? undefined,
          renewalUplift: 0,
          billingFrequency:
            contract.billingFrequency ??
            projectContractTermDefaults.billingFrequency,
          firstInvoiceDate: contract.firstInvoiceDate ?? undefined,
          billedThrough: contract.billedThrough ?? undefined,
          recognizeRevenueFrom: contract.recognizeRevenueFrom ?? undefined,
          invoiceAutomation,
          paymentTermId: contract.paymentTermId ?? undefined,
          currencyCode: contract.currencyCode,
          notes: TiptapText(contract.notes).toString() || undefined,
          ...getCustomFields(contract.customFields)
        }}
      />
    );
  }

  return (
    <ContractDetailsForm
      key={contract.updatedAt ?? id}
      action={path.to.contractSetup(id, "details")}
      initialValues={{
        id,
        customerContractId: contract.customerContractId ?? undefined,
        name: contract.name ?? "",
        contractType: contract.contractType ?? undefined,
        customerId: contract.customerId ?? "",
        invoiceCustomerId: contract.invoiceCustomerId ?? undefined,
        invoiceCustomerContactId:
          contract.invoiceCustomerContactId ?? undefined,
        invoiceCustomerLocationId:
          contract.invoiceCustomerLocationId ?? undefined,
        shipToCustomerLocationId:
          contract.shipToCustomerLocationId ?? undefined,
        salesPersonId: contract.salesPersonId ?? undefined,
        projectId: contract.projectId ?? undefined,
        customerReference: contract.customerReference ?? undefined,
        closeDate: contract.closeDate ?? "",
        startDate: contract.startDate ?? "",
        duration: contractDurationOf({
          endDate: contract.endDate,
          termMonths: contract.termMonths
        }),
        endDate: contract.endDate ?? undefined,
        renewal: contract.renewal ?? "Renew",
        // Stored as a fraction; the form speaks percent points.
        renewalUplift: round(Number(contract.renewalUplift ?? 0) * 100),
        billingFrequency: contract.billingFrequency ?? "Month",
        billingAlignment: contract.billingAlignment ?? "Anniversary",
        billingTiming: contract.billingTiming ?? "Advance",
        firstInvoiceDate: contract.firstInvoiceDate ?? undefined,
        billedThrough: contract.billedThrough ?? undefined,
        recognizeRevenueFrom: contract.recognizeRevenueFrom ?? undefined,
        invoiceAutomation,
        paymentTermId: contract.paymentTermId ?? undefined,
        currencyCode: contract.currencyCode,
        notes: TiptapText(contract.notes).toString() || undefined,
        ...getCustomFields(contract.customFields)
      }}
    />
  );
}
