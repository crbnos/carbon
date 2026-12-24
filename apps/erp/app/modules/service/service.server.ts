// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The operations of the service module: customer assets and service jobs.
// The building blocks they run are in `service.service.ts`.

import {
  postServiceJobInput,
  serviceJobEditPermission
} from "@carbon/api/postings";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import {
  paged,
  payload,
  refusalOf,
  run,
  unwrap
} from "@carbon/api/service-tools.server";
import { getCompanyTimeZone, type Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import {
  serviceJobEstimateStatus,
  serviceJobStatus
} from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { round } from "@carbon/database/precision";
import {
  ConflictError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  ValidationError
} from "@carbon/errors";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { isServiceJobLocked, suggestCoverage } from "@carbon/utils/service-job";
import { z } from "zod";
import * as inventoryPostings from "~/modules/inventory/inventory.service";
import {
  invokePosting,
  refuseKeyWithout,
  refuseUnlessOwned,
  refuseWithoutEmailDelivery
} from "~/modules/shared/shared.service";
import {
  customerAssetPatchValidator,
  customerAssetValidator,
  SERVICE_JOB_STATUS_TRANSITIONS,
  serviceJobAssignmentMoveValidator,
  serviceJobAssignmentValidator,
  serviceJobDayHoursValidator,
  serviceJobEstimateLineValidator,
  serviceJobEstimateResponseValidator,
  serviceJobEstimateSendValidator,
  serviceJobItemValidator,
  serviceJobStatusValidator,
  serviceJobTimeValidator,
  serviceJobUpdateValidator,
  serviceJobValidator,
  customerAssetTypes,
  warrantyStatuses
} from "./service.models";
import { renderServiceJobEstimatePdf } from "./service.pdf";
import * as service from "./service.service";

const logger = getLogger("erp", "service");

/** A child row of a job: the job and the row's id. */
const childRowInput = z.object({
  serviceJobId: z.string().min(1),
  id: z.string().min(1)
});

// --- Customer assets -------------------------------------------------------------

/**
 * List the units at customers, with warranty dates and open service job counts.
 *
 * @remarks
 * One row per shipped or registered serial (`assetType` Sale) and one per
 * unit out on rent on a rental agreement (Rental). A rented unit has no
 * warranty and no service jobs; once returned it leaves the list. Each row
 * carries its count of open service jobs. The warranty status is read on the
 * company's today. Newest first.
 *
 * @param search - Part of the serial number.
 * @param customerId - Only the units of this customer.
 * @param itemId - Only units of this item.
 * @param assetType - Sale or Rental; left out, both.
 * @param warrantyStatus - In warranty: the labor warranty has not ended. Labor ended: the labor warranty ended but the parts warranty runs. Expired: both ended. Any of the three returns Sale units only.
 *
 * @mcp read
 */
export const getCustomerAssets = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    customerId: z.string().nullable().optional(),
    itemId: z.string().nullable().optional(),
    assetType: z.enum(customerAssetTypes).nullable().optional(),
    warrantyStatus: z.enum(warrantyStatuses).nullable().optional()
  }),
  permission: Permissions.Service.CustomerAssets.View,
  async run(ctx, input) {
    const timeZone = await getCompanyTimeZone(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    return paged(
      ctx,
      await service.getCustomerAssets(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, {
          ...input,
          search: input.search ?? null,
          warrantyStatus: input.warrantyStatus ?? null,
          today: datetime.today(timeZone).toString()
        }).build()
      )
    );
  }
});

/**
 * Get one customer asset with its serial, item, customer, site and shipment.
 *
 * @remarks
 * A sold or registered unit at a customer, with its warranty end dates and
 * open service jobs.
 *
 * @param id - The customer asset's id.
 *
 * @mcp read
 */
export const getCustomerAsset = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Service.CustomerAssets.View,
  async run(ctx, { id }) {
    return unwrap(
      ctx,
      await service.getCustomerAsset(ctx.asCaller.supabase, id, ctx.company.id)
    );
  }
});

/**
 * Register a customer asset for a unit sold before Carbon.
 *
 * @remarks
 * A Consumed `trackedEntity` for the typed serial and the customer asset
 * (source Manual), in one transaction. A serial Carbon already tracks for the
 * item, or an item that is not serialized, is a `rule` error.
 *
 * @mcp
 */
export const registerCustomerAsset = defineServiceFn({
  input: customerAssetValidator,
  permission: Permissions.Service.CustomerAssets.Create,

  async run(ctx, input) {
    const refused =
      (await refuseUnlessOwned(ctx, "customer", { id: input.customerId })) ??
      (input.customerLocationId
        ? await refuseUnlessOwned(ctx, "customerLocation", {
            id: input.customerLocationId,
            customerId: input.customerId
          })
        : null);
    if (refused) return refused;

    const registered = await Result.tryPromise({
      try: () =>
        service.registerCustomerAsset(ctx.asSystem.pg, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (registered.isErr()) {
      return registered.error instanceof service.CustomerAssetError
        ? new RuleError({
            message: registered.error.message,
            cause: registered.error
          })
        : new InternalError({
            message: "Failed to register the customer asset",
            cause: registered.error
          });
    }
    return registered.value;
  }
});

/**
 * Change the site, warranty end dates and notes of a customer asset.
 *
 * @remarks
 * The site, the two warranty end dates and the notes of the asset with `id`.
 * A field left out keeps its value; null clears the site or a date.
 *
 * @mcp
 */
export const updateCustomerAsset = defineServiceFn({
  input: customerAssetPatchValidator,
  permission: Permissions.Service.CustomerAssets.Edit,

  async run(ctx, input) {
    if (input.customerLocationId) {
      const asset = await service.companyCustomerAsset(ctx, input.id);
      if (asset instanceof Error) return asset;
      const refused = await refuseUnlessOwned(ctx, "customerLocation", {
        id: input.customerLocationId,
        customerId: asset.customerId
      });
      if (refused) return refused;
    }

    const update = await service.upsertCustomerAsset(ctx.asCaller.supabase, {
      ...input,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update the asset",
        cause: update.error
      });
    }
    return { id: input.id };
  }
});

/** Save a customer asset's notes. */
export const updateCustomerAssetNotes = defineServiceFn({
  input: z.object({ id: z.string(), notes: z.custom<Json>() }),
  permission: Permissions.Service.CustomerAssets.Edit,

  async run(ctx, { id, notes }) {
    const update = await service.updateCustomerAssetNotes(
      ctx.asCaller.supabase,
      { id, notes, companyId: ctx.company.id, updatedBy: ctx.auditUserId }
    );
    if (update.error) return new RuleError({ message: update.error.message });
    return { id };
  }
});

// --- Service jobs: reads -----------------------------------------------------

/**
 * List the company's service jobs with customer, asset, item and assignee.
 *
 * @remarks
 * Newest first.
 *
 * @param search - Part of the job number.
 *
 * @mcp read
 */
export const getServiceJobs = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getServiceJobs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, {
          ...input,
          search: input.search ?? null
        }).build()
      )
    );
  }
});

/**
 * Get one service job with its customer, asset and warranty, item, assignee,
 * source RMA line and, on a rented unit, its rental agreement.
 *
 * @param jobId - The service job's id, not its number.
 *
 * @mcp read
 */
export const getServiceJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, { jobId }) {
    const job = unwrap(
      ctx,
      await service.getServiceJob(ctx.asCaller.supabase, jobId)
    );
    if (isServiceError(job) || !job.rentalAgreementLineId) {
      return isServiceError(job) ? job : { ...job, rentalAgreement: null };
    }
    const line = await service.getRentalAgreementOfLine(
      ctx.asSystem.supabase,
      ctx.company.id,
      job.rentalAgreementLineId
    );
    if (line.error) {
      return new InternalError({
        message: "Failed to load the job's rental agreement",
        cause: line.error
      });
    }
    return { ...job, rentalAgreement: line.data?.rentalAgreement ?? null };
  }
});

/**
 * List the time entries logged on a service job, newest day first.
 *
 * @remarks
 * Each entry carries the employee who worked it.
 *
 * @param jobId - The service job's id, not its number.
 *
 * @mcp read
 */
export const getServiceJobTime = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, { jobId }) {
    return unwrap(
      ctx,
      await service.getServiceJobTime(ctx.asCaller.supabase, jobId)
    );
  }
});

/**
 * List the parts and charges on a service job, in the order they were added.
 *
 * @remarks
 * A charge paid by a reimbursement or supplier invoice line carries that
 * document's number.
 *
 * @param jobId - The service job's id, not its number.
 *
 * @mcp read
 */
export const getServiceJobItems = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, { jobId }) {
    return unwrap(
      ctx,
      await service.getServiceJobItems(ctx.asCaller.supabase, jobId)
    );
  }
});

/**
 * List the lines of a service job's estimate, in sort order.
 *
 * @param jobId - The service job's id, not its number.
 *
 * @mcp read
 */
export const getServiceJobEstimateLines = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, { jobId }) {
    return unwrap(
      ctx,
      await service.getServiceJobEstimateLines(ctx.asCaller.supabase, jobId)
    );
  }
});

/**
 * Get service job assignments in a date range
 *
 * @remarks
 * The technicians scheduled from `startDate` to `endDate` (inclusive), with
 * each job's number, status and customer.
 *
 * @param startDate - The first day, `YYYY-MM-DD`.
 * @param endDate - The last day, `YYYY-MM-DD`.
 * @param locationId - Only the jobs of this location.
 *
 * @mcp read
 */
export const getServiceJobAssignmentsRange = defineServiceFn({
  input: z.object({
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    locationId: z.string().nullish()
  }),
  permission: Permissions.Service.Schedule.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getServiceJobAssignmentsRange(
        ctx.asCaller.supabase,
        ctx.company.id,
        input
      )
    );
  }
});

/**
 * Get the service backlog
 *
 * @remarks
 * A location's open jobs that no technician is assigned to.
 *
 * @mcp read
 */
export const getServiceBacklog = defineServiceFn({
  input: z.object({ locationId: z.string() }),
  permission: Permissions.Service.Schedule.View,
  async run(ctx, { locationId }) {
    return unwrap(
      ctx,
      await service.getServiceBacklog(
        ctx.asCaller.supabase,
        ctx.company.id,
        locationId
      )
    );
  }
});

/**
 * List the service jobs of one customer asset, newest first.
 *
 * @remarks
 * Returns each job's number, status, coverage, work site, problem and dates.
 *
 * @param customerAssetId - The customer asset's id.
 *
 * @mcp read
 */
export const getServiceJobsByAsset = defineServiceFn({
  input: z.object({ customerAssetId: z.string() }),
  permission: Permissions.Service.Jobs.View,
  async run(ctx, { customerAssetId }) {
    return unwrap(
      ctx,
      await service.getServiceJobsByAsset(
        ctx.asCaller.supabase,
        customerAssetId
      )
    );
  }
});

// --- Service jobs: the header ------------------------------------------------

/**
 * Create a service job.
 *
 * @remarks
 * Takes the next job number. The customer, location, contact, customer
 * location and assignee must be the company's; a contact or a
 * customer location must be the customer's, and so must the unit: a
 * customer asset, or a rented unit (`rentalAgreementLineId`) On Rent on the
 * customer's rental agreement. A job on a unit takes its item and serial,
 * and, when no coverage is given, Warranty while the asset's labor or parts
 * warranty runs today, else Billable (a rented unit has no warranty).
 *
 * @param rentalAgreementLineId - The rental line of a unit out on rent.
 *   Not with `customerAssetId`.
 *
 * @mcp
 */
export const createServiceJob = defineServiceFn({
  input: serviceJobValidator,
  permission: Permissions.Service.Jobs.Create,

  async run(ctx, input) {
    const customerId = input.customerId;
    const refused =
      (await refuseUnlessOwned(ctx, "customer", { id: customerId })) ??
      (await refuseUnlessOwned(ctx, "location", { id: input.locationId })) ??
      (input.customerLocationId
        ? await refuseUnlessOwned(ctx, "customerLocation", {
            id: input.customerLocationId,
            customerId
          })
        : null) ??
      (input.customerContactId
        ? await refuseUnlessOwned(ctx, "customerContact", {
            id: input.customerContactId,
            customerId
          })
        : null) ??
      (input.assignee
        ? await service.refuseUnlessEmployee(ctx, input.assignee)
        : null);
    if (refused) return refused;

    const link = input.customerAssetId
      ? { assetType: "Sale" as const, id: input.customerAssetId }
      : input.rentalAgreementLineId
        ? { assetType: "Rental" as const, id: input.rentalAgreementLineId }
        : null;
    const unit = link
      ? await service.companyServiceUnit(ctx, link, [customerId])
      : null;
    if (isServiceError(unit)) return unit;

    let coverage = input.coverage;
    if (!coverage) {
      coverage = unit
        ? suggestCoverage(
            unit,
            datetime
              .today(
                await getCompanyTimeZone(ctx.asSystem.supabase, ctx.company.id)
              )
              .toString()
          )
        : "Billable";
    }

    const insert = await service.insertServiceJob(ctx.asCaller.supabase, {
      customerId,
      customerLocationId: input.customerLocationId,
      customerContactId: input.customerContactId,
      customerAssetId: unit?.customerAssetId ?? null,
      rentalAgreementLineId: unit?.rentalAgreementLineId ?? null,
      itemId: unit?.itemId ?? null,
      trackedEntityId: unit?.trackedEntityId ?? null,
      locationId: input.locationId,
      workSite: input.workSite,
      coverage,
      billingMethod: input.billingMethod,
      priority: input.priority,
      assignee: input.assignee,
      dueDate: input.dueDate,
      problem: service.problemDocument(input.problem),
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (insert.error || !insert.data) {
      return new InternalError({
        message: "Failed to create the service job",
        cause: insert.error
      });
    }
    return insert.data;
  }
});

/**
 * Set one header field on one or more service jobs.
 *
 * @remarks
 * Refused when any of the jobs is Completed, Invoiced or Cancelled. An empty
 * value clears the field, except the customer, location, work site, billing
 * method and priority. Ids must be the company's; an asset also sets the
 * job's item and serial. A customer location, contact or asset must be the
 * job's customer's, and a rental unit (`rentalAgreementLineId`) must be On
 * Rent on the customer's agreement; setting one unit clears the other, and
 * clearing one is refused on a job the other holds. A job
 * from a return, on an asset or on a rental unit keeps its customer,
 * and a job with issued parts keeps its location. `findings` and
 * `resolution` take the editor's document as JSON; `repairable` takes `true`
 * or `false`. `laborBillRate` (per hour) also sets the price of the job's
 * Labor estimate lines, and is refused once the estimate is Sent or
 * Accepted; `fixedPrice` is refused unless the job is Fixed Price. The
 * status and the coverage are not set here.
 *
 * @mcp
 */
export const updateServiceJob = defineServiceFn({
  input: serviceJobUpdateValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { ids, field, value }) {
    const jobs = await ctx.asCaller.supabase
      .from("serviceJob")
      .select(
        "id, status, customerId, salesReturnOrderLineId, customerAssetId, rentalAgreementLineId, estimateStatus, billingMethod"
      )
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (jobs.error) {
      return new InternalError({
        message: "Failed to load the service jobs",
        cause: jobs.error
      });
    }
    if (jobs.data.length !== new Set(ids).size) {
      return new NotFoundError({ message: "Service job not found" });
    }
    if (jobs.data.some((job) => isServiceJobLocked(job.status))) {
      return new RuleError({ message: service.SERVICE_JOB_LOCKED });
    }

    const refused = await service.serviceJobFieldRefusal(
      ctx,
      jobs.data,
      field,
      value
    );
    if (refused) return refused;

    const values = await service.serviceJobFieldValues(ctx, field, value);
    if (isServiceError(values)) return values;

    if (field === "laborBillRate") {
      const rated = await Result.tryPromise({
        try: () =>
          service.updateServiceJobLaborBillRate(ctx.asSystem.pg, {
            ids,
            companyId: ctx.company.id,
            updatedBy: ctx.auditUserId,
            laborBillRate: values.laborBillRate ?? null
          }),
        catch: (cause) =>
          new InternalError({
            message: "Failed to update the bill rate",
            cause
          })
      });
      if (rated.isErr()) return rated.error;
      return { ids };
    }

    const update = await service.updateServiceJob(ctx.asCaller.supabase, {
      ids,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      values
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update the service job",
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Start, hold, resume or cancel a service job.
 *
 * @remarks
 * Start moves an Open job to In Progress. Hold moves an Open or In Progress
 * job to On Hold, and Resume moves it back to In Progress. Cancel closes any
 * job that is not Completed, Invoiced or Cancelled, and only while it has no
 * time entries and no parts issued. Complete, Reopen and a coverage change
 * post journals and are not done here.
 *
 * @mcp
 */
export const setServiceJobStatus = defineServiceFn({
  input: serviceJobStatusValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { jobId, action }) {
    const job = await service.editableServiceJob(ctx, jobId);
    if (isServiceError(job)) return job;

    const transition = SERVICE_JOB_STATUS_TRANSITIONS[action];
    if (!transition.from.includes(job.status)) {
      return new RuleError({
        message: `A job that is ${job.status} cannot ${action}`
      });
    }

    if (action === "Cancel") {
      const [time, parts] = await Promise.all([
        ctx.asCaller.supabase
          .from("serviceJobTime")
          .select("id", { count: "exact", head: true })
          .eq("serviceJobId", jobId)
          .eq("companyId", ctx.company.id),
        ctx.asCaller.supabase
          .from("serviceJobItem")
          .select("id", { count: "exact", head: true })
          .eq("serviceJobId", jobId)
          .eq("companyId", ctx.company.id)
          .eq("lineType", "Part")
      ]);
      if (time.error || parts.error) {
        return new InternalError({
          message: "Failed to load the job's time and parts",
          cause: time.error ?? parts.error
        });
      }
      if ((time.count ?? 0) > 0 || (parts.count ?? 0) > 0) {
        return new RuleError({
          message:
            "A job with time entries or issued parts cannot be cancelled. Remove them first."
        });
      }
    }

    const update = await ctx.asCaller.supabase
      .from("serviceJob")
      .update({
        status: transition.to,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", jobId)
      .eq("companyId", ctx.company.id)
      .eq("status", job.status)
      .in("status", serviceJobStatus.from(transition.to, transition.from))
      .select("id");
    if (update.error) {
      return new InternalError({
        message: "Failed to update the job status",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      return new ConflictError({
        message: "The job's status changed. Reload it."
      });
    }
    return { id: jobId, status: transition.to };
  }
});

// --- Service jobs: postings --------------------------------------------------

const [completeInput, reopenInput, setCoverageInput] =
  postServiceJobInput.options;

/**
 * Complete a service job.
 *
 * @remarks
 * Runs `post-service-job`. Time posts as it is logged; Complete first posts
 * any time cost not yet posted (Dr the coverage account, Cost of Service or
 * Warranty Expense / Cr Labor Absorption at hours × the entry's cost rate)
 * and is refused if that fails. Refused when the job is not Open, In
 * Progress or On Hold, or has a clock running. A job from an RMA line
 * updates the RMA's status.
 *
 * @mcp
 */
export const completeServiceJob = defineServiceFn({
  input: completeInput.omit({ action: true }),
  permission: serviceJobEditPermission,

  async run(ctx, input) {
    return run(ctx, "post-service-job", () =>
      service.postServiceJob(ctx, { action: "complete", ...input })
    );
  }
});

/**
 * Reopen a Completed service job.
 *
 * @remarks
 * Runs `post-service-job`: moves the job back to In Progress. It posts no
 * journal: the time cost stays posted. An Invoiced job cannot reopen, nor
 * can a job whose RMA unit was shipped back, scrapped or replaced.
 *
 * @mcp
 */
export const reopenServiceJob = defineServiceFn({
  input: reopenInput.omit({ action: true }),
  permission: serviceJobEditPermission,

  async run(ctx, input) {
    return run(ctx, "post-service-job", () =>
      service.postServiceJob(ctx, { action: "reopen", ...input })
    );
  }
});

/**
 * Change a service job's coverage: Billable, Warranty or Contract.
 *
 * @remarks
 * Runs `post-service-job`: the cost of the parts already issued moves from
 * the old coverage account to the new one in one journal, and the posted
 * time cost moves in a second. Refused once the job is Completed, Invoiced
 * or Cancelled.
 *
 * @mcp
 */
export const setServiceJobCoverage = defineServiceFn({
  input: setCoverageInput.omit({ action: true }),
  permission: serviceJobEditPermission,

  async run(ctx, input) {
    return run(ctx, "post-service-job", () =>
      service.postServiceJob(ctx, { action: "set-coverage", ...input })
    );
  }
});

/**
 * Draft the invoice of a Completed Billable service job.
 *
 * @remarks
 * Runs `create-service-invoice`: one Draft sales invoice. A Time and
 * Materials job bills its billable hours on one Labor line at the job's bill
 * rate (refused while the job has none), then each billable part and charge;
 * a Fixed Price job bills one plain line, with no item, at the fixed price.
 * `fixedPrice` sets the price of a Fixed Price job that has none, in the
 * same transaction; it is refused on any other job. Every line names the job, so
 * posting the invoice writes revenue only: the parts already left stock. The
 * job moves to Invoiced. Refused unless the job is Completed and Billable.
 * Returns the invoice.
 *
 * @mcp
 */
export const createServiceInvoice = defineServiceFn({
  input: service.createServiceInvoiceInput,
  permission: Permissions.all(
    Permissions.Service.Jobs.Edit,
    Permissions.Invoicing.SalesInvoices.Create
  ),

  async run(ctx, input) {
    return run(ctx, "create-service-invoice", () =>
      service.createServiceInvoice(ctx, input)
    );
  }
});

// --- Service jobs: the estimate ----------------------------------------------

/**
 * Add or save a line of a service job's estimate.
 *
 * @remarks
 * With no `itemId` it is a Labor line: its quantity is hours and its unit
 * price is the job's bill rate (refused while the job has none). Otherwise a
 * part or a charge at `unitPrice`; the item must be the company's. Refused
 * when the job is Completed, Invoiced or Cancelled, and while the estimate is
 * Sent or Accepted.
 *
 * @mcp
 */
export const upsertServiceJobEstimateLine = defineServiceFn({
  input: serviceJobEstimateLineValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { id, ...line }) {
    const job = await service.editableServiceJob(ctx, line.serviceJobId);
    if (isServiceError(job)) return job;
    if (job.estimateStatus === "Sent" || job.estimateStatus === "Accepted") {
      return new RuleError({
        message: `The estimate is ${job.estimateStatus}. Its lines cannot change.`
      });
    }
    let unitPrice: number;
    if (line.itemId) {
      const refused = await refuseUnlessOwned(ctx, "item", {
        id: line.itemId
      });
      if (refused) return refused;
      if (line.unitPrice === undefined) {
        return new ValidationError({ message: "Unit price is required" });
      }
      unitPrice = line.unitPrice;
    } else {
      if (job.laborBillRate === null) {
        return new RuleError({ message: "Set the job's bill rate first." });
      }
      unitPrice = job.laborBillRate;
    }

    const values = { ...line, unitPrice };
    const upsert = await service.upsertServiceJobEstimateLine(
      ctx.asCaller.supabase,
      id
        ? {
            ...values,
            id,
            companyId: ctx.company.id,
            updatedBy: ctx.auditUserId
          }
        : { ...values, companyId: ctx.company.id, createdBy: ctx.auditUserId }
    );
    return unwrap(ctx, upsert);
  }
});

/**
 * Remove a line from a service job's estimate.
 *
 * @remarks
 * Refused when the job is Completed, Invoiced or Cancelled, and while the
 * estimate is Sent or Accepted.
 *
 * @mcp destructive
 */
export const deleteServiceJobEstimateLine = defineServiceFn({
  input: childRowInput,
  permission: Permissions.Service.Jobs.Full,

  async run(ctx, { serviceJobId, id }) {
    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;
    if (job.estimateStatus === "Sent" || job.estimateStatus === "Accepted") {
      return new RuleError({
        message: `The estimate is ${job.estimateStatus}. Its lines cannot change.`
      });
    }
    return unwrap(
      ctx,
      await service.deleteServiceJobEstimateLine(ctx.asCaller.supabase, {
        id,
        serviceJobId,
        companyId: ctx.company.id
      })
    );
  }
});

/**
 * Send a service job's estimate to the customer.
 *
 * @remarks
 * Only a Billable job has an estimate, and it needs at least one line. Marks
 * the estimate Sent now and the job Awaiting Approval. Refused when the job is
 * Completed, Invoiced or Cancelled, or the estimate is already Accepted. The
 * estimate PDF is filed in the job's files first; when it cannot be made,
 * nothing changes. With `notification` Email the PDF is then emailed to
 * `customerContact` (and `cc`); when that fails the estimate is still Sent and
 * `warning` says so.
 *
 * @param customerContact - The customer contact to email; required with Email
 * @mcp
 */
export const sendServiceJobEstimate = defineServiceFn({
  input: serviceJobEstimateSendValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { jobId, notification, customerContact, cc, bcc }) {
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    if (notification === "Email" && !customerContact) {
      return new ValidationError({
        message: "Customer contact is required for email"
      });
    }
    const job = await service.editableServiceJob(ctx, jobId);
    if (isServiceError(job)) return job;
    if (job.coverage !== "Billable") {
      return new RuleError({
        message: "Only a Billable job has an estimate"
      });
    }
    if (job.estimateStatus === "Accepted") {
      return new RuleError({ message: "The estimate was already accepted" });
    }
    // A job's first estimate has no status yet: it is a Draft.
    const estimate = job.estimateStatus ?? "Draft";
    if (!serviceJobEstimateStatus.can(estimate, "Sent")) {
      return new RuleError({
        message: serviceJobEstimateStatus.refusal(estimate, "Sent")
      });
    }
    if (!serviceJobStatus.can(job.status, "Awaiting Approval")) {
      return new RuleError({
        message: serviceJobStatus.refusal(job.status, "Awaiting Approval")
      });
    }

    const lines = await ctx.asCaller.supabase
      .from("serviceJobEstimateLine")
      .select("id", { count: "exact", head: true })
      .eq("serviceJobId", jobId)
      .eq("companyId", ctx.company.id);
    if (lines.error) {
      return new InternalError({
        message: "Failed to load the estimate",
        cause: lines.error
      });
    }
    if (!lines.count) {
      return new RuleError({
        message: "Add a line to the estimate before sending it"
      });
    }

    // The PDF is filed on the job before anything changes, as a quote's is on
    // Finalize: a send that cannot produce its estimate changes nothing.
    const render = await Result.tryPromise({
      try: () =>
        renderServiceJobEstimatePdf(ctx.asCaller.supabase, {
          id: jobId,
          companyId: ctx.company.id,
          companyGroupId: ctx.company.groupId
        }),
      catch: (error) => error
    });
    if (render.isErr()) {
      logger.error("Failed to render the service job estimate", {
        companyId: ctx.company.id,
        serviceJobId: jobId,
        error: render.error
      });
    }
    const rendered = render.isOk() ? render.value : null;
    if (!rendered) {
      return new InternalError({
        message: "Failed to generate the estimate PDF"
      });
    }
    const filed = await service.fileServiceJobEstimatePdf(ctx, {
      jobId,
      serviceJobId: rendered.estimate.serviceJobId,
      pdf: rendered.pdf
    });
    if (isServiceError(filed)) return filed;

    const now = datetime.timestamp();
    const sending = ctx.asCaller.supabase
      .from("serviceJob")
      .update({
        estimateStatus: "Sent",
        estimateSentAt: now,
        estimateRespondedAt: null,
        estimateRespondedBy: null,
        status: "Awaiting Approval",
        updatedBy: ctx.auditUserId,
        updatedAt: now
      })
      .eq("id", jobId)
      .eq("companyId", ctx.company.id)
      .eq("status", job.status)
      .in("status", serviceJobStatus.from("Awaiting Approval"));
    // Only while the estimate is still as it was read.
    const update = await (
      job.estimateStatus === null
        ? sending.is("estimateStatus", null)
        : sending.eq("estimateStatus", job.estimateStatus)
    ).select("id");
    if (update.error) {
      return new InternalError({
        message: "Failed to send the estimate",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      return new ConflictError({
        message: "The job's status changed. Reload it."
      });
    }

    if (notification !== "Email" || !customerContact) {
      return { id: jobId, warning: null };
    }
    // The estimate is Sent either way; a failed email is reported, not undone.
    const emailed = await Result.tryPromise({
      try: () =>
        service.emailServiceJobEstimate(ctx, {
          serviceJobId: rendered.estimate.serviceJobId,
          customerContactId: customerContact,
          cc,
          bcc,
          companyName: rendered.companyName,
          total: rendered.estimate.total,
          itemName: rendered.estimate.itemName,
          serial: rendered.estimate.serial,
          pdf: rendered.pdf,
          fileName: filed.fileName
        }),
      catch: (error) => error
    });
    if (emailed.isErr()) {
      logger.error("Failed to email the service job estimate", {
        companyId: ctx.company.id,
        serviceJobId: jobId,
        error: emailed.error
      });
      return {
        id: jobId,
        warning: "The estimate is marked Sent, but the email failed"
      };
    }
    return { id: jobId, warning: null };
  }
});

/**
 * Reopen a service job's estimate, as a quote is reopened to Draft.
 *
 * @remarks
 * For an estimate that is Sent, Accepted or Declined, on a job that is not
 * Completed, Invoiced or Cancelled. The estimate goes back to Draft, so its
 * lines and the job's bill rate can change and it can be sent again; the
 * customer's answer is cleared. A job Awaiting Approval goes back to Open,
 * and a Declined estimate's "not repairable" is undone. Each send files its
 * own PDF, so the earlier ones stay in the job's files.
 *
 * @mcp
 */
export const reopenServiceJobEstimate = defineServiceFn({
  input: z.object({ jobId: z.string().min(1) }),
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { jobId }) {
    const job = await service.editableServiceJob(ctx, jobId);
    if (isServiceError(job)) return job;
    if (
      job.estimateStatus !== "Sent" &&
      job.estimateStatus !== "Accepted" &&
      job.estimateStatus !== "Declined"
    ) {
      return new RuleError({
        message: "Only a sent or answered estimate is reopened"
      });
    }

    const status = job.status === "Awaiting Approval" ? "Open" : job.status;
    const now = datetime.timestamp();
    const update = await ctx.asCaller.supabase
      .from("serviceJob")
      .update({
        estimateStatus: "Draft",
        estimateRespondedAt: null,
        estimateRespondedBy: null,
        ...(status !== job.status ? { status } : {}),
        ...(job.estimateStatus === "Declined" ? { repairable: null } : {}),
        updatedBy: ctx.auditUserId,
        updatedAt: now
      })
      .eq("id", jobId)
      .eq("companyId", ctx.company.id)
      .eq("status", job.status)
      .in("status", serviceJobStatus.from(status))
      .eq("estimateStatus", job.estimateStatus)
      .in(
        "estimateStatus",
        serviceJobEstimateStatus.from("Draft", ["Sent", "Accepted", "Declined"])
      )
      .select("id");
    if (update.error) {
      return new InternalError({
        message: "Failed to reopen the estimate",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      return new ConflictError({ message: "The job changed. Reload it." });
    }
    return { id: jobId };
  }
});

/**
 * Record the customer's answer to a sent estimate.
 *
 * @remarks
 * Accepted: the repair starts, so the job goes to In Progress, and a Fixed
 * Price job's price becomes the estimate total (each line's quantity × unit
 * price). Declined: the unit
 * is not repaired (`repairable` false) and the job goes back to Open, where
 * Complete closes it and bills the evaluation time. Either way the
 * response time is stored, and `estimateRespondedBy` (who gave the answer)
 * when given. Refused unless the estimate is Sent.
 *
 * @mcp
 */
export const recordServiceJobEstimateResponse = defineServiceFn({
  input: serviceJobEstimateResponseValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { jobId, response, estimateRespondedBy }) {
    const job = await service.editableServiceJob(ctx, jobId);
    if (isServiceError(job)) return job;
    if (job.estimateStatus !== "Sent") {
      return new RuleError({
        message: "Send the estimate before recording a response"
      });
    }
    const status = response === "Accepted" ? "In Progress" : "Open";
    if (!serviceJobStatus.can(job.status, status)) {
      return new RuleError({
        message: serviceJobStatus.refusal(job.status, status)
      });
    }

    let fixedPrice: number | undefined;
    if (response === "Accepted" && job.billingMethod === "Fixed Price") {
      const lines = await ctx.asCaller.supabase
        .from("serviceJobEstimateLine")
        .select("quantity, unitPrice")
        .eq("serviceJobId", jobId)
        .eq("companyId", ctx.company.id);
      if (lines.error) {
        return new InternalError({
          message: "Failed to load the estimate",
          cause: lines.error
        });
      }
      fixedPrice = round(
        lines.data.reduce(
          (sum, line) => sum + Number(line.quantity) * Number(line.unitPrice),
          0
        )
      );
    }

    const now = datetime.timestamp();
    const update = await ctx.asCaller.supabase
      .from("serviceJob")
      .update({
        estimateStatus: response,
        estimateRespondedAt: now,
        estimateRespondedBy: estimateRespondedBy || null,
        status,
        ...(response === "Accepted" ? { fixedPrice } : { repairable: false }),
        updatedBy: ctx.auditUserId,
        updatedAt: now
      })
      .eq("id", jobId)
      .eq("companyId", ctx.company.id)
      .in("status", serviceJobStatus.from(status))
      .in("estimateStatus", serviceJobEstimateStatus.from(response, ["Sent"]))
      .select("id");
    if (update.error) {
      return new InternalError({
        message: "Failed to record the response",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      return new ConflictError({
        message: "The estimate changed. Reload it."
      });
    }
    return { id: jobId };
  }
});

// --- Service jobs: time ------------------------------------------------------

/**
 * Add or save a time entry on a service job.
 *
 * @remarks
 * Hours one employee worked on one day. The employee must be an active
 * employee of the company. Refused when the job is Completed, Invoiced or
 * Cancelled, or when the company has no labor cost rate (Settings →
 * Service). Then the job's time cost posts: a closed entry costs hours × the
 * cost rate, Dr the coverage account / Cr Labor Absorption. When that fails,
 * the entry is still saved and `warning` says so.
 *
 * @mcp
 */
export const upsertServiceJobTime = defineServiceFn({
  input: serviceJobTimeValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { id, ...time }) {
    const job = await service.editableServiceJob(ctx, time.serviceJobId);
    if (isServiceError(job)) return job;
    const refused =
      (await service.refuseUnlessEmployee(ctx, time.employeeId)) ??
      (await service.refuseWithoutLaborCostRate(ctx));
    if (refused) return refused;

    const upsert = await service.upsertServiceJobTime(
      ctx.asCaller.supabase,
      id
        ? { ...time, id, companyId: ctx.company.id, updatedBy: ctx.auditUserId }
        : { ...time, companyId: ctx.company.id, createdBy: ctx.auditUserId }
    );
    const saved = unwrap(ctx, upsert);
    if (isServiceError(saved)) return saved;

    const postingError = await service.postServiceJobTime(
      ctx,
      time.serviceJobId
    );
    return {
      ...saved,
      warning: postingError
        ? `Time entry saved, but its cost did not post: ${postingError}`
        : null
    };
  }
});

/**
 * Remove a time entry from a service job.
 *
 * @remarks
 * Refused when the job is Completed, Invoiced or Cancelled, or when the
 * company has no labor cost rate (Settings → Service). Then the job's time
 * cost posts again, which reverses the entry's cost; when that fails, the
 * entry is still removed and `warning` says so.
 *
 * @mcp destructive
 */
export const deleteServiceJobTime = defineServiceFn({
  input: childRowInput,
  permission: Permissions.Service.Jobs.Full,

  async run(ctx, { serviceJobId, id }) {
    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;
    const refused = await service.refuseWithoutLaborCostRate(ctx);
    if (refused) return refused;

    const removed = unwrap(
      ctx,
      await service.deleteServiceJobTime(ctx.asCaller.supabase, {
        id,
        serviceJobId,
        companyId: ctx.company.id
      })
    );
    if (isServiceError(removed)) return removed;

    const postingError = await service.postServiceJobTime(ctx, serviceJobId);
    return {
      ...removed,
      warning: postingError
        ? `Time entry removed, but its cost was not reversed: ${postingError}`
        : null
    };
  }
});

/**
 * Stop every clock running on a service job.
 *
 * @remarks
 * Each running entry ends now. Its hours are the time since it started, and
 * its day is the company's day it started on. Then the job's time cost
 * posts; when that fails, the clocks are still stopped and `warning` says
 * so. Refused when the job is Completed, Invoiced or Cancelled. A job with no
 * running clock stops nothing.
 *
 * @mcp
 */
export const stopServiceJobClock = defineServiceFn({
  input: z.object({ serviceJobId: z.string().min(1) }),
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { serviceJobId }) {
    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;

    const stopping = await Result.tryPromise({
      try: () =>
        service.stopServiceJobClocks(ctx.asSystem.pg, {
          serviceJobId,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to stop the clock", cause })
    });
    if (stopping.isErr()) return stopping.error;
    const stopped = stopping.value;

    const postingError =
      stopped.length > 0
        ? await service.postServiceJobTime(ctx, serviceJobId)
        : null;
    return {
      ids: stopped,
      warning: postingError
        ? `Clock stopped, but its cost did not post: ${postingError}`
        : null
    };
  }
});

/**
 * Set the caller's total hours on a service job for one day, from My Time.
 *
 * @remarks
 * The difference from the day's clock entries is written to the day's one
 * manual entry (no clock): saved, added, or removed at 0. The job's time
 * cost posts in the same transaction. A total below the clock entries writes
 * nothing and comes back as `warning`: clock time is edited on the job.
 * Refused when the job is Completed, Invoiced or Cancelled, or when the
 * company has no labor cost rate (Settings → Service). Like My Time and the
 * MES clock it needs only company membership: any employee may log time on
 * any open job, since more than one person works on a job. Service time
 * never goes through timesheet submit or approval. An API key needs
 * Edit on Service Jobs.
 *
 * @mcp
 */
export const setServiceJobDayHours = defineServiceFn({
  input: serviceJobDayHoursValidator,
  // Your own time, on any open job.
  permission: "employee",

  async run(ctx, input) {
    const refused =
      refuseKeyWithout(ctx, Permissions.Service.Jobs.Edit) ??
      (await service.refuseWithoutLaborCostRate(ctx));
    if (refused) return refused;
    return run(ctx, "setServiceJobDayHours", () =>
      service.setServiceJobDayHours(ctx.asSystem.pg, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        employeeId: ctx.auditUserId
      })
    );
  }
});

// --- Service jobs: charges ---------------------------------------------------

/**
 * Add or save a charge on a service job.
 *
 * @remarks
 * A Service item with a price, such as a trip fee. The item must be a Service
 * item of the company. Refused when the job is Completed, Invoiced or
 * Cancelled. A part is issued from stock instead, through the `issue`
 * posting.
 *
 * A charge that was a real cost (a hotel, a part bought on site) names the
 * line that paid it: `reimbursementLineId` (a Posted reimbursement) or
 * `purchaseInvoiceLineId` (a posted supplier invoice line with an account),
 * never both. Its unit cost is then that line's base amount ÷ the quantity;
 * with no link it is 0. The linked document already posted the journal, so
 * the job posts nothing. A line that already pays another charge is refused.
 *
 * @mcp
 */
export const upsertServiceJobCharge = defineServiceFn({
  input: serviceJobItemValidator,
  permission: Permissions.Service.Jobs.Edit,

  async run(ctx, { id, ...charge }) {
    const job = await service.editableServiceJob(ctx, charge.serviceJobId);
    if (isServiceError(job)) return job;
    const refused = await service.refuseUnlessServiceItem(
      ctx,
      charge.itemId,
      "A charge"
    );
    if (refused) return refused;
    const cost = await service.chargeCost(ctx, { id, ...charge });
    if (isServiceError(cost)) return cost;

    const upsert = await service.upsertServiceJobItem(
      ctx.asCaller.supabase,
      id
        ? {
            ...charge,
            ...cost,
            id,
            companyId: ctx.company.id,
            updatedBy: ctx.auditUserId
          }
        : {
            ...charge,
            ...cost,
            companyId: ctx.company.id,
            createdBy: ctx.auditUserId
          }
    );
    if (service.isChargeCostLinkTaken(upsert.error)) {
      return new RuleError({ message: service.CHARGE_COST_LINE_TAKEN });
    }
    return unwrap(ctx, upsert);
  }
});

/**
 * Get the posted lines a service job charge's cost can be linked to
 *
 * @remarks
 * Lines of Posted reimbursements and of posted supplier invoices that post to
 * an account, newest first, at most 100 of each, with their document number,
 * description, base-currency amount and account. Lines that already pay
 * another charge are left out; the line `serviceJobItemId` is linked to is
 * always listed. `employeeId` and `supplierId` narrow the reimbursements and
 * the invoices. `coverageAccount` is the account the job's cost goes to, to
 * compare each line's account with.
 *
 * @mcp read
 */
export const getLinkableCostLines = defineServiceFn({
  input: z.object({
    serviceJobId: z.string().min(1),
    serviceJobItemId: z.string().optional(),
    employeeId: z.string().optional(),
    supplierId: z.string().optional()
  }),
  permission: Permissions.Service.Jobs.View,

  async run(ctx, { serviceJobId, ...args }) {
    const client = ctx.asCaller.supabase;
    const [lines, coverageAccount] = await Promise.all([
      service.getLinkableCostLines(client, ctx.company.id, args),
      service.getServiceJobCoverageAccount(client, ctx.company.id, serviceJobId)
    ]);
    const result = unwrap(ctx, lines, coverageAccount);
    if (isServiceError(result)) return result;
    return { lines: result[0] ?? [], coverageAccount: result[1] };
  }
});

/**
 * Remove a charge from a service job.
 *
 * @remarks
 * Charges only: a part goes back to stock through the `issue` posting.
 * Refused when the job is Completed, Invoiced or Cancelled.
 *
 * @mcp destructive
 */
export const deleteServiceJobCharge = defineServiceFn({
  input: childRowInput,
  permission: Permissions.Service.Jobs.Full,

  async run(ctx, { serviceJobId, id }) {
    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;
    return unwrap(
      ctx,
      await service.deleteServiceJobItem(ctx.asCaller.supabase, {
        id,
        serviceJobId,
        companyId: ctx.company.id
      })
    );
  }
});

// --- Service jobs: parts -----------------------------------------------------

/**
 * Issue a part from stock to a service job.
 *
 * @remarks
 * Refused when the job is Completed, Invoiced or Cancelled, or the item is
 * not the company's. A serial or batch part names the tracked entities it
 * takes in `children`, each with a quantity more than 0, in stock at the job's
 * location: each draw must fit in the one storage unit there that holds most
 * of that serial or lot. Any other part takes `quantity` (more than 0) from
 * inventory at the job's location. The stock leaves inventory through the
 * `issue` posting, which posts its cost to the job's coverage account; its
 * refusal is returned as it is.
 *
 * @mcp
 */
export const issueServiceJobPart = defineServiceFn({
  input: z.object({
    serviceJobId: z.string().min(1),
    itemId: z.string().min(1),
    unitOfMeasureCode: z.string().min(1),
    quantity: z.number().optional(),
    children: z
      .array(
        z.object({
          trackedEntityId: z.string(),
          quantity: z.number().positive()
        })
      )
      .optional()
  }),
  permission: Permissions.Service.Jobs.Edit,

  async run(
    ctx,
    { serviceJobId, itemId, unitOfMeasureCode, quantity, children }
  ) {
    const total = children
      ? children.reduce((sum, child) => sum + child.quantity, 0)
      : (quantity ?? 0);
    if (total <= 0) {
      return new ValidationError({
        message: "Quantity must be greater than 0"
      });
    }

    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;
    const owned = await refuseUnlessOwned(ctx, "item", { id: itemId });
    if (owned) return owned;

    const tracked = !!children && children.length > 0;
    const issued = await invokePosting(
      ctx,
      "issue",
      tracked
        ? {
            type: "serviceJobTrackedEntities" as const,
            serviceJobId,
            itemId,
            unitOfMeasureCode,
            children
          }
        : {
            type: "serviceJobInventory" as const,
            serviceJobId,
            itemId,
            unitOfMeasureCode,
            quantity: total
          },
      inventoryPostings.issueMaterial
    );
    if (issued.error) return refusalOf(issued.error);
    return { serviceJobId, itemId };
  }
});

/**
 * Remove a part from a service job and return it to stock.
 *
 * @remarks
 * The part must be the job's, and the job not Completed, Invoiced or
 * Cancelled. Everything still issued on the line goes back to inventory
 * through the `issue` posting, which reverses its cost from the coverage
 * account, and the line is removed. A charge is removed with
 * `deleteServiceJobCharge` instead.
 *
 * @mcp destructive
 */
export const unissueServiceJobPart = defineServiceFn({
  input: childRowInput,
  permission: Permissions.Service.Jobs.Full,

  async run(ctx, { serviceJobId, id }) {
    const job = await service.editableServiceJob(ctx, serviceJobId);
    if (isServiceError(job)) return job;

    const item = await ctx.asCaller.supabase
      .from("serviceJobItem")
      .select("id")
      .eq("id", id)
      .eq("serviceJobId", serviceJobId)
      .eq("companyId", ctx.company.id)
      .eq("lineType", "Part")
      .maybeSingle();
    if (item.error) {
      return new InternalError({
        message: "Failed to remove the part",
        cause: item.error
      });
    }
    if (!item.data) return new NotFoundError({ message: "Part not found" });

    const returned = await invokePosting(
      ctx,
      "issue",
      { type: "serviceJobUnconsume" as const, serviceJobItemId: id },
      inventoryPostings.issueMaterial
    );
    if (returned.error) return refusalOf(returned.error);
    return { id };
  }
});

// --- Service jobs: assignments -----------------------------------------------

/**
 * Schedule a technician on a service job for a day, or save the assignment.
 *
 * @remarks
 * The employee must be an active employee of the company. A job has one
 * assignment per technician per day. Refused when the job is Completed,
 * Invoiced or Cancelled.
 *
 * @mcp
 */
export const upsertServiceJobAssignment = defineServiceFn({
  input: serviceJobAssignmentValidator,
  permission: Permissions.Service.Schedule.Edit,

  async run(ctx, { id, ...assignment }) {
    const job = await service.editableServiceJob(ctx, assignment.serviceJobId);
    if (isServiceError(job)) return job;
    const refused = await service.refuseUnlessEmployee(
      ctx,
      assignment.employeeId
    );
    if (refused) return refused;

    const upsert = await service.upsertServiceJobAssignment(
      ctx.asCaller.supabase,
      id
        ? {
            ...assignment,
            id,
            companyId: ctx.company.id,
            updatedBy: ctx.auditUserId
          }
        : {
            ...assignment,
            companyId: ctx.company.id,
            createdBy: ctx.auditUserId
          }
    );
    if (classify(upsert.error)?.kind === "duplicate") {
      return new ConflictError({
        message: "The job is already scheduled for this technician on this day"
      });
    }
    return unwrap(ctx, upsert);
  }
});

/**
 * Move a service job assignment to another technician or day.
 *
 * @remarks
 * When the job is already scheduled for that technician on that day, the two
 * merge and their planned hours add. The employee must be an active employee
 * of the company. Refused when the job is Completed, Invoiced or Cancelled.
 *
 * @mcp
 */
export const moveServiceJobAssignment = defineServiceFn({
  input: serviceJobAssignmentMoveValidator,
  permission: Permissions.Service.Schedule.Edit,

  async run(ctx, { id, employeeId, scheduledDate }) {
    const assignment = await ctx.asCaller.supabase
      .from("serviceJobAssignment")
      .select("id, serviceJobId")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (assignment.error) {
      return new InternalError({
        message: "Failed to load the assignment",
        cause: assignment.error
      });
    }
    if (!assignment.data)
      return new NotFoundError({ message: "Assignment not found" });

    const job = await service.editableServiceJob(
      ctx,
      assignment.data.serviceJobId
    );
    if (isServiceError(job)) return job;
    const refused = await service.refuseUnlessEmployee(ctx, employeeId);
    if (refused) return refused;

    return service.moveServiceJobAssignment(ctx.asSystem.pg, {
      id,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      employeeId,
      scheduledDate
    });
  }
});

/**
 * Remove a technician's assignment from a service job.
 *
 * @remarks
 * Refused when the job is Completed, Invoiced or Cancelled.
 *
 * @mcp destructive
 */
export const deleteServiceJobAssignment = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Service.Schedule.Full,

  async run(ctx, { id }) {
    const assignment = await ctx.asCaller.supabase
      .from("serviceJobAssignment")
      .select("id, serviceJobId")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (assignment.error) {
      return new InternalError({
        message: "Failed to load the assignment",
        cause: assignment.error
      });
    }
    if (!assignment.data)
      return new NotFoundError({ message: "Assignment not found" });

    const job = await service.editableServiceJob(
      ctx,
      assignment.data.serviceJobId
    );
    if (isServiceError(job)) return job;

    return unwrap(
      ctx,
      await service.deleteServiceJobAssignment(ctx.asCaller.supabase, {
        id,
        companyId: ctx.company.id
      })
    );
  }
});
