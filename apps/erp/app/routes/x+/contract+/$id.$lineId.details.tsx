// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteData } from "~/hooks";
import {
  CONTRACT_READ_GATE,
  contractLineBillingFormValues,
  customerContractLineValidator
} from "~/modules/sales/sales.models";
import {
  getContract,
  projectRevenueRefusal
} from "~/modules/sales/sales.service";
import type { ContractRouteData } from "~/modules/sales/ui/Contracts";
import {
  ContractLineForm,
  ContractLineSummary
} from "~/modules/sales/ui/Contracts";
import { path, requestReferrer } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    // Both contract lists open the same contract page.
    CONTRACT_READ_GATE
  );

  const { id, lineId } = params;
  if (!id) throw notFound("id not found");
  if (!lineId) throw notFound("lineId not found");

  const line = await api.sales.getContractLine({
    customerContractLineId: lineId
  });
  if (
    line.error ||
    line.data.companyId !== companyId ||
    line.data.customerContractId !== id
  ) {
    throw redirect(
      path.to.contractDetails(id),
      await flash(request, error(line.error, "Failed to load the line"))
    );
  }

  // A part CLIN (spec section 10): the jobs that build it and the deliveries
  // that hand it over, for its next step. Read with the user's client, so a
  // user without production or inventory access sees none.
  if (line.data.item?.type !== "Part") {
    return { line: line.data, prototype: null };
  }
  const [jobs, deliveries, task] = await Promise.all([
    client
      .from("job")
      .select("id, jobId, status, quantity, quantityComplete")
      .eq("customerContractLineId", lineId)
      .eq("companyId", companyId)
      .order("createdAt"),
    client
      .from("shipmentLine")
      .select(
        "id, shippedQuantity, shipment!inner(id, shipmentId, status, sourceDocument, postingDate)"
      )
      .eq("lineId", lineId)
      .eq("companyId", companyId)
      .eq("shipment.sourceDocument", "Customer Contract")
      .order("createdAt"),
    line.data.projectElementId
      ? client
          .from("projectElement")
          .select("targetDate")
          .eq("id", line.data.projectElementId)
          .eq("companyId", companyId)
          .maybeSingle()
      : Promise.resolve({ data: null })
  ]);
  const delivered = (deliveries.data ?? [])
    .filter((row) => row.shipment.status === "Posted")
    .reduce((sum, row) => sum + Number(row.shippedQuantity), 0);

  return {
    line: line.data,
    prototype: {
      jobs: (jobs.data ?? []).map((job) => ({
        ...job,
        quantity: Number(job.quantity),
        quantityComplete: Number(job.quantityComplete)
      })),
      deliveries: (deliveries.data ?? []).map((row) => ({
        id: row.id,
        shippedQuantity: Number(row.shippedQuantity),
        shipment: row.shipment
      })),
      delivered,
      taskTargetDate: task.data?.targetDate ?? null
    }
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api, client, companyId } = await authorize(
    request,
    Permissions.Sales.ServiceContracts.Edit
  );

  const { id, lineId } = params;
  if (!id) throw notFound("id not found");
  if (!lineId) throw notFound("lineId not found");

  const contract = await getContract(client, id, companyId);
  if (contract.error || contract.data?.companyId !== companyId) {
    throw redirect(
      path.to.contracts,
      await flash(request, error(contract.error, "Contract not found"))
    );
  }

  const formData = await request.formData();
  const validation = await validator(customerContractLineValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...line } = validation.data;

  // Back to where the form was opened: the line's page, or the setup grid
  // that opened it as a modal.
  const back = requestReferrer(request) ?? path.to.contractLine(id, lineId);

  const upgrade = await projectRevenueRefusal(companyId, [line]);
  if (upgrade) {
    throw redirect(back, await flash(request, error(null, upgrade)));
  }

  // The form posts the whole line, so a field it left empty is cleared, not
  // kept. `updateContractLine` refuses a line of another contract, a
  // contract that is not a Draft and an item its basis does not take, and
  // decides the tax.
  const update = await api.sales.updateContractLine({
    ...clearedLineFields(),
    ...withoutUndefined(line),
    // The form always posts the field: an empty one clears the code.
    taxCodeId: formData.has("taxCodeId") ? (line.taxCodeId ?? null) : undefined,
    customerContractId: id,
    id: lineId
  });
  if (update.error) {
    throw redirect(
      back,
      await flash(request, error(update.error, "Failed to update line"))
    );
  }

  throw redirect(back, await flash(request, success("Updated line")));
}

/** Every field of a line, cleared. */
function clearedLineFields() {
  return Object.fromEntries(
    Object.keys(customerContractLineValidator.shape).map((field) => [
      field,
      null
    ])
  );
}

function withoutUndefined<T extends object>(values: T) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}

/** One line of the contract. Editable while the contract is a Draft; an
 *  Active contract's lines change through Amend. */
export default function ContractLineRoute() {
  const { line, prototype } = useLoaderData<typeof loader>();

  const routeData = useRouteData<ContractRouteData>(
    path.to.contract(line.customerContractId)
  );
  if (!routeData) return null;

  const { contract } = routeData;

  // Only a Draft's lines change; a locked line reads as text.
  if (contract.status !== "Draft") {
    return (
      <ContractLineSummary
        line={line}
        currencyCode={contract.currencyCode}
        prototype={
          prototype && contract.status === "Active"
            ? {
                ...prototype,
                projectId: line.projectId ?? contract.projectId ?? null
              }
            : null
        }
      />
    );
  }

  return (
    <ContractLineForm
      key={`${line.id}-${line.updatedAt ?? ""}`}
      title={line.description || line.item?.name || line.itemId}
      initialValues={{
        id: line.id,
        customerContractId: line.customerContractId,
        revenueType: line.revenueType,
        itemId: line.itemId,
        description: line.description ?? undefined,
        quantity: Number(line.quantity),
        rate: Number(line.rate),
        rateUnit: line.rateUnit ?? undefined,
        // Stored as a 0–1 fraction; the form takes percent points.
        discountPercent: round(Number(line.discountPercent) * 100),
        discountEndsOn: line.discountEndsOn ?? undefined,
        taxPercent: round(Number(line.taxPercent) * 100),
        taxCodeId: line.taxCodeId ?? undefined,
        startDate: line.startDate,
        endDate: line.endDate ?? undefined,
        goLiveDate: line.goLiveDate ?? undefined,
        revenueMethod: line.revenueMethod,
        revenueStartDate: line.revenueStartDate ?? undefined,
        revenueEndDate: line.revenueEndDate ?? undefined,
        projectId: line.projectId ?? undefined,
        lineItemNumber: line.lineItemNumber ?? undefined,
        parentLineId: line.parentLineId ?? undefined,
        ...contractLineBillingFormValues(line)
      }}
      currencyCode={contract.currencyCode}
      billingBasis={contract.billingBasis}
    />
  );
}
