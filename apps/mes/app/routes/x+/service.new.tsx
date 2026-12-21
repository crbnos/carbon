// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { serviceJobCreatePermission } from "@carbon/api/postings";
import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { userContext } from "#/context";
import { serviceJobNewValidator } from "#/services/models";
import {
  CLOCK_ALREADY_RUNNING,
  getRunningServiceClock,
  getServiceLaborRates,
  getServiceUnit,
  insertServiceJob,
  isRunningClockConflict,
  SERVICE_LABOR_COST_RATE_MISSING,
  startServiceClock
} from "#/services/service.service";
import { path } from "#/utils/path";

const log = getLogger("mes", "service-job");

/**
 * MES → Service → New Job: a job on a unit (or only a customer), In
 * Progress, assigned to the technician, with their clock started on it.
 */
export async function action({ context, request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.all(serviceJobCreatePermission, Permissions.Mes.Service.View)
  );
  const locationId = context.get(userContext)?.locationId;

  const formData = await request.formData();
  const validation = await validator(serviceJobNewValidator).validate(formData);
  if (validation.error) {
    return validationError(validation.error);
  }
  const input = validation.data;

  if (!locationId) {
    return data(
      {},
      await flash(request, error(null, "Choose your location first"))
    );
  }

  const serviceRole = await getCarbonServiceRole();

  // The writes below are service-role, so every id from the form must be this
  // company's: the customer, and the unit (which must be that customer's). A
  // rental line is a unit only while On Rent.
  const link = input.customerAssetId
    ? { assetType: "Sale" as const, id: input.customerAssetId }
    : input.rentalAgreementLineId
      ? { assetType: "Rental" as const, id: input.rentalAgreementLineId }
      : null;
  const [customer, unit, rates, running] = await Promise.all([
    serviceRole
      .from("customer")
      .select("id")
      .eq("id", input.customerId)
      .eq("companyId", companyId)
      .maybeSingle(),
    link ? getServiceUnit(serviceRole, companyId, link) : null,
    getServiceLaborRates(serviceRole, companyId),
    getRunningServiceClock(serviceRole, { employeeId: userId, companyId })
  ]);
  if (
    !customer.data ||
    (unit && (!unit.data || unit.data.customerId !== input.customerId))
  ) {
    log.warning("Service job references records outside the company", {
      companyId,
      customerId: input.customerId,
      customerAssetId: input.customerAssetId,
      rentalAgreementLineId: input.rentalAgreementLineId,
      error: customer.error ?? unit?.error
    });
    return data(
      {},
      await flash(request, error(null, "Customer or asset not found"))
    );
  }
  if (rates.error) {
    return data(
      {},
      await flash(
        request,
        error(rates.error, "Failed to load the company settings")
      )
    );
  }
  // The job starts a clock, whose cost posts at the company's cost rate.
  if (rates.data.costRate === null) {
    return data(
      {},
      await flash(request, error(null, SERVICE_LABOR_COST_RATE_MISSING))
    );
  }
  if (running.data) {
    return data(
      {},
      await flash(
        request,
        error(
          null,
          `Your clock is running on ${
            running.data.serviceJob?.serviceJobId ?? "another job"
          }. Stop it first.`
        )
      )
    );
  }

  const job = await insertServiceJob(serviceRole, {
    customerId: input.customerId,
    customerAssetId: unit?.data?.assetType === "Sale" ? unit.data.id : null,
    rentalAgreementLineId:
      unit?.data?.assetType === "Rental" ? unit.data.id : null,
    itemId: unit?.data?.itemId ?? null,
    trackedEntityId: unit?.data?.trackedEntityId ?? null,
    locationId,
    workSite: input.workSite,
    coverage: input.coverage,
    problem: input.problem,
    assignee: userId,
    laborBillRate: rates.data.billRate,
    companyId,
    createdBy: userId
  });
  if (job.error || !job.data) {
    return data(
      {},
      await flash(request, error(job.error, "Failed to create the service job"))
    );
  }

  const clock = await startServiceClock(serviceRole, {
    serviceJobId: job.data.id,
    employeeId: userId,
    billable: input.coverage === "Billable",
    companyId,
    createdBy: userId
  });
  if (clock.error) {
    throw redirect(
      path.to.serviceJob(job.data.id),
      await flash(
        request,
        error(
          clock.error,
          isRunningClockConflict(clock.error)
            ? CLOCK_ALREADY_RUNNING
            : `${job.data.serviceJobId} created, but the clock did not start`,
          { serviceJobId: job.data.id }
        )
      )
    );
  }

  throw redirect(
    path.to.serviceJob(job.data.id),
    await flash(request, success(`${job.data.serviceJobId} created`))
  );
}
