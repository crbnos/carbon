// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { timerEndPermission, timerStartPermission } from "@carbon/api/postings";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { loadDemandStripes } from "@carbon/api/stock-stripes";
import { fetchAllByIds, type Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { jobStatus as jobStatusMachine } from "@carbon/database/lifecycle";
import { greedyFillAllocation } from "@carbon/database/pick-order";
import { readPickOrderPool } from "@carbon/database/pick-order-reads";
import { Result } from "@carbon/database/postgrest";
import { EPSILON, round, scrapAllowance } from "@carbon/database/precision";
import {
  loadProductionRecord,
  productionRecordChanged
} from "@carbon/database/production-record-reads";
import { workCenterMaterialBlock } from "@carbon/ee/rules.server";
import { ASSEMBLER_SERVICE_API_KEY, ASSEMBLER_SERVICE_URL } from "@carbon/env";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  UnavailableError,
  ValidationError
} from "@carbon/errors";
import { storage } from "@carbon/files";
import { batchTrigger, trigger } from "@carbon/jobs";
import {
  inspectionTargetOf,
  inspectionUploadPath,
  listInspectionResults,
  recordInspectionResult as recordResult,
  resolveInspectionTarget
} from "@carbon/lib/production/inspection-results";
import * as issueLots from "@carbon/lib/production/issue-lots.server";
import * as materialIssue from "@carbon/lib/production/material-issue";
import {
  quantityStepOrderRefusal,
  setJobOperationStatus as setOperationStatus
} from "@carbon/lib/production/operation-status";
import { reworkCompletionRefusal } from "@carbon/lib/production/required-scans";
import {
  getJobCompletionScanShortfall,
  getRequiredScanShortfall
} from "@carbon/lib/production/required-scans-read";
import {
  isSerialEntityIncompleteForOperation,
  JOB_PAUSED_REFUSAL
} from "@carbon/lib/production/shop-floor";
import * as stepRecord from "@carbon/lib/production/step-record";
import * as timer from "@carbon/lib/production/timer";
import { readUnitHolds } from "@carbon/lib/production/unit-hold-read";
import {
  getTrackedEntitiesForOperation,
  readOperationUnitFacts
} from "@carbon/lib/production/work-unit-resolve";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { getLogger } from "@carbon/logger";
import { runLocationSchedule } from "@carbon/planning";
import { chunkArray } from "@carbon/utils/arrays";
import { async } from "@carbon/utils/async";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import {
  inspectionSpecColumn,
  stepKeyColumn
} from "@carbon/utils/inspection-spec";
import { groupBy } from "@carbon/utils/object";
import {
  MAX_PHOTO_CAPTURES,
  photoCapturesColumn
} from "@carbon/utils/photo-captures";
import { requireAffected } from "@carbon/utils/require-affected";
import { sql } from "kysely";
import { nanoid } from "nanoid";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { signRecordFileUrl } from "~/modules/documents/documents.service";
import {
  cancelOpenPickingListsForJob,
  getUnitTraceability as readUnitTraceability,
  getUnitTraceabilityInput,
  issueMaterial,
  linkPartToUnit as postPartLink,
  linkPartToUnitInput,
  mergeTrackedEntities,
  reassignTrackedPart as postPartReassignment,
  reassignTrackedPartInput,
  scrapJobReworkUnit
} from "~/modules/inventory/inventory.service";
import { getDefaultStorageUnitForJob } from "~/modules/inventory/inventory.utils";
import { methodCommitFieldsValidator } from "~/modules/items/items.models";
import {
  commitItemMethodRows,
  commitMethodRows,
  getMethodCommit,
  getMethodCommits,
  getMethodRollout as readMethodRollout,
  queueJobMethodUpgrades,
  runMethodCommit,
  getUnreleasedChangeOrderItems,
  itemRule,
  jobCreationRefusal,
  type MethodRowChange,
  newStepChildChanges,
  saveMethodRefusal,
  unreleasedChangeOrderItemsMessage
} from "~/modules/items/items.service";
import { applyTransferPlanningActions } from "~/modules/projects/projects.service";
import { isSalesOrderClosed } from "~/modules/sales/sales.models";
import { resolveJobConfiguration } from "~/modules/sales/sales.utils";
import {
  inspectionPlanRequired,
  jobOperationDescriptionNote,
  methodItemType,
  methodType,
  newStepPartValidator,
  newStepSlideValidator,
  normalizeOperationSourceIds,
  optionalTiptapDoc,
  workInstructionInput,
  requiredTiptapDoc,
  slideAnnotationValidator
} from "~/modules/shared/shared.models";
import {
  customFieldValues,
  stepResultSpecFields
} from "~/modules/shared/shared.models";
import {
  getCompanyTimeZone,
  isActiveCompanyEmployee,
  invokeCreate,
  invokePosting,
  refuseUnlessOwned,
  withOperationStandards,
  withPartLinks,
  workInstructionFromText,
  outsideProcessingTargetsRefusal
} from "~/modules/shared/shared.service";
import { decodeCursor } from "~/utils/cursor";
import {
  type AssemblyModelState,
  assemblyStepComponentsReassignValidator,
  baseJobOperationValidator,
  bulkJobValidator,
  CANCELLABLE_JOB_STATUSES,
  copyPeopleBoardValidator,
  copyPeopleWeekValidator,
  deadlineTypes,
  floorOperatorInput,
  getAssemblyModelState,
  getDueDateForColumn,
  isAssemblyPlanRunning,
  isBatchDissolvable,
  isJobBulkReleasable,
  isJobEditableFromPlanning,
  isJobLocked,
  JOB_DELETABLE_STATUSES,
  JOB_LOCKED_MESSAGE,
  JOB_LOCKED_STATUSES,
  jobOperationStatus as jobOperationStatuses,
  jobStatus,
  jobValidator,
  makeToAssetItemError,
  reworkJobValidator,
  reworkUnitsInput,
  PLANNING_EDITABLE_JOB_STATUSES,
  peopleAbsenceRangeValidator,
  peopleAbsenceValidator,
  peopleAssignmentValidator,
  peopleDayValidator,
  peopleHoursValidator,
  peopleMoveCellValidator,
  peopleMoveValidator,
  peopleOvertimeBulkValidator,
  peopleWeekAssignValidator,
  peopleWeekMoveValidator,
  peopleRestoreValidator,
  peopleWeekUnassignValidator,
  plannedOrderIdValidator,
  procedureStatus,
  productionEventValidator,
  productionOrderValidator,
  productionQuantityEditGate,
  productionQuantityValidator,
  SCHEDULED_JOB_STATUSES,
  salesOrderToJobValidator,
  scheduleJobUpdateValidator,
  scheduleOperationReorderValidator,
  shouldStartAssemblyPlan,
  updatePlannedOrderValidator
} from "./production.models";
import type { JobStatus } from "./production.service";
import * as service from "./production.service";
import * as utils from "./production.utils";
import {
  jobReleaseProblems,
  startingPurchaseOrders
} from "./ui/Jobs/job-release-logic";

const logger = getLogger("erp", "production");

/**
 * Re-plan after an item's planning inputs change.
 *
 * @remarks
 * Its reordering policy, order multiple, minimum / maximum order quantity,
 * batch size, lead time. The planning pages list MRP's stored suggestions, so
 * without a run they kept the old sizing until the next scheduled one (every 3
 * hours) — an order multiple saved now read as ignored. A failed run never
 * fails the save.
 */
export const replanAfterItemChange = defineServiceFn({
  input: z.object({ itemId: z.string() }),
  // Whoever may save the item's planning may have it re-planned.
  permission: itemRule("Edit", { id: "itemId" }),

  async run(ctx, { itemId }) {
    await service.replanAfterChange(ctx, `item ${itemId} planning saved`);
  }
});

/**
 * Promote a Draft job to Planned.
 *
 * @remarks
 * The job page's Planned and the planning drawer's Plan. MRP does not count a
 * Draft job as supply, so a Draft job and a Make suggestion for the same need
 * sat side by side and could both be built. In order, as `releaseJobs` does:
 * the requirements recalculation (a failure stops here, with the job still
 * Draft, so MRP never counts a job whose requirements are stale), the guarded
 * status flip (only from Draft), then MRP — which now counts the job, so the
 * Make suggestion shrinks by it. No scheduler notice: the scheduler places
 * only released jobs (`activeJobStatuses`), and a Planned job's dates and
 * priority are unchanged. The planning drawer checks the job's location and
 * that no sales order owns it before it calls this.
 *
 * Returns `conflict` when the job is no longer Draft. `warning` is set when
 * the job is Planned but MRP did not run.
 */
export const planDraftJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // Before the recalculation, which runs with the service role.
    const job = await ctx.asCaller.supabase
      .from("job")
      .select("status")
      .eq("id", jobId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (job.error) {
      return new InternalError({
        message: "Failed to read the job",
        cause: job.error
      });
    }
    if (!job.data) return new NotFoundError({ message: "Job not found" });
    if (job.data.status !== "Draft") {
      return new ConflictError({
        message: "Only a Draft job can be planned."
      });
    }

    const recalc = await service.recalculateJobRequirements(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { id: jobId, companyId, userId }
    );
    if (recalc.error) {
      return new InternalError({
        message:
          "The job's materials and operations could not be recalculated, so it was not planned. Recalculate the job and try again.",
        cause: recalc.error
      });
    }

    const flipped = await service.updateJobStatus(ctx.asCaller.supabase, {
      id: jobId,
      companyId,
      status: "Planned",
      updatedBy: userId,
      fromStatuses: ["Draft"]
    });
    if (flipped.error) {
      return new InternalError({
        message: "Failed to plan the job",
        cause: flipped.error
      });
    }
    if (!flipped.updated) {
      return new ConflictError({
        message: "Only a Draft job can be planned."
      });
    }

    const mrp = await service.runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
      type: "job",
      id: jobId,
      companyId,
      userId
    });
    if (mrp.error) {
      logger.error("MRP failed after planning a Draft job", {
        companyId,
        jobId,
        error: mrp.error
      });
      return {
        warning:
          "The job is Planned, but the suggestions were not refreshed. Press Recalculate."
      };
    }
    return { warning: null };
  }
});

/**
 * Release jobs that have been checked.
 *
 * @remarks
 * The step every release path shares (`releaseJobs`, `releaseBatchMemberJobs`).
 * Per job, in order: refresh requirements, run MRP, flip to Ready, number the
 * serial units when the item's timing is `jobRelease`, put outside operations
 * on purchase orders, stamp releasedDate. Scheduling is the
 * caller's (one location run, or a notify, after all jobs are released).
 * Validation (`getJobReleaseReadiness`) is the caller's, BEFORE this runs.
 *
 * `purchaseOrdersBySupplierId` maps a supplier to "new" or the id of one of
 * its Draft or Planned Outside Processing POs in its currency; a
 * supplier's first "new" PO is reused for the jobs after it, so a batch puts
 * each supplier's outside operations from every member job on one PO. The map
 * is returned with those POs filled in, for a caller releasing job by job.
 *
 * Serial numbering at release never stops it: a job whose units could not be
 * numbered is listed in `warnings` and released, and its units draw their
 * numbers at their first touch or at completion.
 *
 * It stops at the first job that fails, and that is `failure`, not an error:
 * `releasedJobIds` are the jobs that ARE Ready when this returns. After a
 * failure past the status flip (purchase orders, release date) the job is
 * released, and the caller must still schedule it and say so. The one error
 * comes before any job: a chosen PO that cannot take its supplier's outside
 * processing lines refuses the call (`rule`), and no job changes.
 */
export const releaseCheckedJobs = defineServiceFn({
  input: z.object({
    jobIds: z.array(z.string()),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string()),
    source: z.enum(["erp", "kanban", "mrp"]).default("erp")
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobIds, purchaseOrdersBySupplierId, source }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const purchaseOrders = { ...purchaseOrdersBySupplierId };
    const releasedJobIds: string[] = [];
    const warnings: { jobId: string; message: string }[] = [];
    const report = (
      failure: (InternalError | ConflictError | ValidationError) | null
    ) => ({
      purchaseOrdersBySupplierId: purchaseOrders,
      releasedJobIds,
      warnings,
      failure
    });

    // A chosen order that cannot take a supplier's outside processing lines
    // refuses the release before the first job changes.
    const targetRefusal = await outsideProcessingTargetsRefusal(
      ctx.asSystem.pg,
      companyId,
      purchaseOrders
    );
    if (targetRefusal) return new RuleError({ message: targetRefusal });

    const reworkJobIds = new Set(
      jobIds.length > 0
        ? (
            await ctx.asSystem.pg
              .selectFrom("job")
              .select("id")
              .where("id", "in", jobIds)
              .where("companyId", "=", companyId)
              .where("reworkFromStock", "=", true)
              .execute()
          ).map((job) => job.id)
        : []
    );

    for (const id of jobIds) {
      const recalc = await service.recalculateJobRequirements(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { id, companyId, userId }
      );
      if (recalc.error) {
        return report(
          new InternalError({
            message: "The job could not be recalculated",
            cause: recalc.error
          })
        );
      }

      // A failed plan never blocks a release: the scheduled MRP run (every 3
      // hours) and Material Planning's Recalculate both repair it.
      const mrp = await service.runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
        type: "job",
        id,
        companyId,
        userId
      });
      if (mrp.error) {
        logger.error("MRP failed during job release", {
          companyId,
          jobId: id,
          error: mrp.error
        });
      }

      // A rework job takes its units from stock in the transaction that sets
      // it Ready: a unit no longer in stock leaves the job unreleased.
      if (reworkJobIds.has(id)) {
        const released = await Result.tryPromise({
          try: () =>
            service.releaseReworkJob(ctx.asSystem.pg, {
              id,
              companyId,
              userId
            }),
          catch: (error) => error
        });
        if (released.isErr()) {
          const error = released.error;
          if (error instanceof ValidationError) return report(error);
          const refused = service.ruleRefusal(error);
          if (refused) return report(refused);
          return report(
            new InternalError({
              message: "The job could not be released",
              cause: error
            })
          );
        }
        if (released.value.priorStatus) {
          await service.raiseJobStatusMoment({
            id,
            companyId,
            updatedBy: userId,
            source,
            updated: released.value.updated,
            priorStatus: released.value.priorStatus,
            status: "Ready"
          });
        }
        if (!released.value.updated) {
          return report(
            new ConflictError({
              message: "The job is no longer Draft or Planned"
            })
          );
        }
      }

      // Only a job still waiting for release flips: the caller checked the
      // status before the recalculation and MRP above, and someone may have
      // cancelled or released it since.
      const update = reworkJobIds.has(id)
        ? { error: null, updated: true }
        : await service.updateJobStatus(
            ctx.asCaller.supabase,
            {
              id,
              companyId,
              status: "Ready",
              updatedBy: userId,
              fromStatuses: ["Draft", "Planned"]
            },
            { source }
          );
      if (update.error) {
        return report(
          new InternalError({
            message: "The job could not be released",
            cause: update.error
          })
        );
      }
      if (!update.updated) {
        return report(
          new ConflictError({
            message: "The job is no longer Draft or Planned"
          })
        );
      }
      releasedJobIds.push(id);

      // Under the jobRelease serial number timing (the item's, else the
      // company's) every unit is numbered now. The job is already Ready, so a
      // failure is a warning, not a refusal.
      const numbered = await service.assignJobSerialNumbersAtRelease(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { jobId: id, companyId, userId }
      );
      if (!numbered) {
        warnings.push({
          jobId: id,
          message:
            "The job is released, but its serial numbers could not be assigned"
        });
      }

      // Under autoPickingListOnRelease the job gets its picking list now. The
      // job is already Ready, so a failure is a warning and a note on the job.
      const picking = await service.createReleasePickingList(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { jobId: id, companyId, userId }
      );
      if (picking.error) {
        logger.error("Picking list at release failed", {
          companyId,
          jobId: id,
          error: picking.error
        });
        const noting = await Result.tryPromise({
          try: async () => {
            const noted = await service.appendJobNoteParagraph(
              ctx.asSystem.pg,
              {
                jobId: id,
                companyId,
                text: `Carbon released the job but could not create its picking list: ${picking.error}`
              }
            );
            if (!noted) {
              logger.error(
                "Failed to note the picking list failure on the job",
                {
                  companyId,
                  jobId: id,
                  error: "No job row matched"
                }
              );
            }
          },
          catch: (error) => error
        });
        if (noting.isErr()) {
          logger.error("Failed to note the picking list failure on the job", {
            companyId,
            jobId: id,
            error: noting.error
          });
        }
        warnings.push({
          jobId: id,
          message:
            "The job is released, but its picking list could not be created"
        });
      }

      const purchaseOrder = await invokeCreate(
        { db: ctx.asSystem.pg, companyId, userId },
        {
          type: "purchaseOrderFromJob",
          jobId: id,
          purchaseOrdersBySupplierId: purchaseOrders
        }
      );
      if (purchaseOrder.error) {
        return report(
          new InternalError({
            message: `The job is released, but its purchase orders could not be created: ${getErrorMessage(
              purchaseOrder.error,
              "unknown error"
            )}`,
            cause: purchaseOrder.error
          })
        );
      }
      Object.assign(
        purchaseOrders,
        purchaseOrder.data?.purchaseOrderIdsBySupplierId ?? {}
      );

      // The date feeds the completion-time KPI and nothing else writes it, so a
      // silent failure would be permanent.
      const stamped = await requireAffected(
        ctx.asCaller.supabase
          .from("job")
          .update({ releasedDate: datetime.timestamp() })
          .eq("id", id)
          .eq("companyId", companyId)
          .select("id")
      );
      if (stamped.error) {
        logger.error("Failed to stamp the release date", {
          companyId,
          jobId: id,
          error: stamped.error
        });
        return report(
          new InternalError({
            message:
              "The job is released, but its release date could not be saved",
            cause: stamped.error
          })
        );
      }
    }
    return report(null);
  }
});

type JobRef = { jobId: string; readableId: string };

/**
 * Release Draft or Planned jobs to the shop floor and schedule their locations.
 *
 * @remarks
 * Checks each Draft or Planned job and releases the ones that pass. A job that
 * fails a check stays as it is.
 *
 * Each released job goes through these steps, in order: its requirements are
 * recalculated and MRP runs (a failed MRP run does not stop the release), it is
 * set Ready, serial units are numbered when the item's serial number timing is
 * job release, a picking list is created when the company setting for a picking
 * list on release is on, its outside operations are put on purchase orders (a
 * new one, or one you choose of the supplier's Draft or Planned Outside
 * Processing orders in its currency), and the release date is stamped. After every job is released, the locations of the released jobs
 * are scheduled.
 *
 * A job can be released and still return a warning. It is then in `released`
 * and in `warnings`: its serial numbers, picking list, purchase orders or
 * release date failed after it was set Ready.
 *
 * A job is not released when:
 * - it has nothing to make
 * - manufacturing is blocked for its item
 * - an assembly has no operations
 * - an outside operation has no supplier, or several and none chosen
 * - it is Make to Asset and cannot complete to its asset
 * - a supplier has Draft or Planned Outside Processing purchase orders and no
 *   choice was sent
 *
 * @param jobIds - The jobs to release.
 * @param supplierProcessByOperationId - The supplier process to use for each
 * outside operation, by operation id. It is saved on the operation before the
 * checks run. Refused when the supplier process is for a different process than
 * the operation's, or the operation is not on these jobs.
 * @param purchaseOrdersBySupplierId - For each supplier id, `new` or the id of
 * one of its Draft or Planned Outside Processing purchase orders in its
 * currency, to add the outside operations to. For any other order, the
 * outside operations go on a new purchase order.
 * @param carriedPurchaseOrders - The purchase order each supplier went on in an
 * earlier call of the same release, as that call returned it in
 * `purchaseOrdersBySupplierId`. A release of many jobs can run as several
 * calls: pass this so the jobs of a later call go on that purchase order
 * instead of asking for a choice.
 * @returns `released`, `failed` (each with its reason), `skipped` (not Draft or
 * Planned), `warnings` (released, but serial numbers, the picking list,
 * purchase orders or the release date failed), whether the locations were
 * `scheduled`, and `purchaseOrdersBySupplierId` for the next call.
 *
 * @mcp
 */
export const releaseJobs = defineServiceFn({
  input: z.object({
    jobIds: z.array(z.string()).min(1),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string()).optional(),
    carriedPurchaseOrders: z.record(z.string(), z.string()).optional(),
    supplierProcessByOperationId: z.record(z.string(), z.string()).default({})
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(
    ctx,
    {
      jobIds,
      purchaseOrdersBySupplierId,
      carriedPurchaseOrders,
      supplierProcessByOperationId
    }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const jobs: {
      id: string;
      jobId: string;
      status: (typeof jobStatus)[number] | null;
      locationId: string | null;
    }[] = [];
    // An `in` filter rides in the request URL, so ids are read in groups.
    for (const batch of chunkArray([...new Set(jobIds)], 100)) {
      const page = await client
        .from("job")
        .select("id, jobId, status, locationId")
        .in("id", batch)
        .eq("companyId", companyId);
      if (page.error) {
        return new InternalError({
          message: "Failed to load the jobs",
          cause: page.error
        });
      }
      jobs.push(...page.data);
    }

    const found = new Set(jobs.map((job) => job.id));
    const failed: (JobRef & { message: string })[] = jobIds
      .filter((id) => !found.has(id))
      .map((id) => ({ jobId: id, readableId: id, message: "not found" }));
    const skipped: (JobRef & { status: string | null })[] = [];
    const releasable = jobs
      .filter((job) => {
        if (isJobBulkReleasable(job.status)) return true;
        skipped.push({
          jobId: job.id,
          readableId: job.jobId,
          status: job.status
        });
        return false;
      })
      .sort((a, b) => a.jobId.localeCompare(b.jobId));

    const stamped = await service.stampSupplierChoices(ctx, {
      jobIds: releasable.map((job) => job.id),
      choices: supplierProcessByOperationId
    });
    if (stamped) return stamped;

    const readiness = await service.getJobReleaseReadiness(
      client,
      releasable.map((job) => job.id),
      companyId,
      ctx.asSystem.supabase
    );
    if (readiness.error || !readiness.data) {
      return new InternalError({
        message: "Failed to validate the jobs",
        cause: readiness.error
      });
    }
    const readinessByJobId = new Map(
      readiness.data.jobs.map((job) => [job.id, job] as const)
    );
    // A supplier's first new PO is reused by the jobs after it.
    const starting = startingPurchaseOrders(readiness.data.suppliers, {
      chosen: purchaseOrdersBySupplierId,
      carried: carriedPurchaseOrders
    });
    let purchaseOrders = starting.purchaseOrders;

    const released: JobRef[] = [];
    const warnings: (JobRef & { message: string })[] = [];
    const locationIds = new Set<string>();
    for (const job of releasable) {
      const ref = { jobId: job.id, readableId: job.jobId };
      const ready = readinessByJobId.get(job.id);
      const problems = ready
        ? [
            ...jobReleaseProblems(ready),
            // With no choice sent there is no dialog to make one in.
            ...(ready.supplierIds.some((id) =>
              starting.suppliersToChoose.has(id)
            )
              ? [
                  "choose a purchase order for its outside operations on the job"
                ]
              : [])
          ]
        : ["could not be validated"];
      if (problems.length > 0) {
        failed.push({ ...ref, message: problems.join("; ") });
        continue;
      }

      const result = await releaseCheckedJobs(ctx, {
        jobIds: [job.id],
        purchaseOrdersBySupplierId: purchaseOrders
      });
      const failure = result.isErr() ? result.error : result.value.failure;
      const value = result.isOk() ? result.value : null;
      if (value) purchaseOrders = value.purchaseOrdersBySupplierId;
      // A job whose id came back released IS Ready, error or not: it must be
      // scheduled and counted, whatever failed after.
      if (!value?.releasedJobIds.includes(job.id)) {
        failed.push({ ...ref, message: failure?.message ?? "" });
        continue;
      }
      if (failure) warnings.push({ ...ref, message: failure.message });
      for (const warning of value?.warnings ?? []) {
        warnings.push({ ...ref, message: warning.message });
      }
      if (job.locationId) locationIds.add(job.locationId);
      released.push(ref);
    }

    // After every status flip is persisted: the scheduler only places jobs
    // that are already released. One run per location.
    let scheduled = true;
    for (const locationId of locationIds) {
      const ran = await Result.tryPromise({
        try: () =>
          runLocationSchedule({
            db: ctx.asSystem.pg,
            client: ctx.asSystem.supabase,
            locationId,
            companyId,
            userId: ctx.auditUserId
          }),
        catch: (error) => error
      });
      if (ran.isErr()) {
        logger.error("Failed to schedule released jobs", {
          companyId,
          locationId,
          error: ran.error
        });
        scheduled = false;
      }
    }

    return {
      released,
      warnings,
      failed,
      skipped,
      scheduled,
      purchaseOrdersBySupplierId: {
        ...carriedPurchaseOrders,
        ...purchaseOrders
      }
    };
  }
});
/**
 * Set a job to Cancelled, return its unconsumed picked material and cancel its picking list lines.
 *
 * @remarks
 * The one cancel path: the job status route and the planning Cancel action
 * both call it, so neither can skip a step. In order:
 *   1. set the job Cancelled and clear its assignee, only while it is in
 *      `fromStatuses` (by default any status a job can be cancelled from),
 *   2. end the job's running timers (a batch timer, shared with other jobs,
 *      keeps running),
 *   3. return the picked material the job did not consume,
 *   4. cancel its lines on every open picking list.
 * A refused cancel changes nothing. The job stays Cancelled when step 2, 3
 * or 4 fails; every such failure is named in the one `warning`.
 *
 * Returns `notFound` for a job that is not this company's, and `conflict`
 * when the job is not in `fromStatuses`.
 *
 * @mcp
 */
export const cancelJob = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    /**
     * Cancel only while the job is still in one of these statuses, checked
     * in the status UPDATE. Planning's Cancel sends Draft / Planned: it read
     * the status earlier, and a job released since must not lose its picks.
     */
    fromStatuses: z.array(z.enum(jobStatus)).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId, fromStatuses = [...CANCELLABLE_JOB_STATUSES] }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // The steps below write past RLS: the job must be this company's first.
    const job = await ctx.asSystem.pg
      .selectFrom("job")
      .select("status")
      .where("id", "=", jobId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!job) return new NotFoundError({ message: "Job not found" });

    const update = await service.updateJobStatus(ctx.asCaller.supabase, {
      id: jobId,
      companyId,
      status: "Cancelled",
      assignee: null,
      updatedBy: userId,
      fromStatuses
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update job status",
        cause: update.error
      });
    }
    if (!update.updated) {
      return new ConflictError({
        message: "The job's status changed; cancel it on the job"
      });
    }

    const warnings: string[] = [];
    const cancelWarning = (reasons: string[]) =>
      reasons.length > 0
        ? `The job is cancelled, but ${reasons.join(" and ")}.`
        : null;
    const stopped = await Result.tryPromise({
      try: async () => {
        const ended = await service.endOpenProductionEventsForJob(
          ctx.asSystem.pg,
          { jobId, companyId, userId }
        );
        const unposted = await service.postStoppedTimers(ctx, ended);
        if (unposted.length > 0) {
          logger.error("Posting stopped timers failed after a cancel", {
            companyId,
            jobId,
            reasons: unposted
          });
          warnings.push("the cost of its stopped timers was not posted");
        }
      },
      catch: (error) => error
    });
    if (stopped.isErr()) {
      logger.error("Ending running timers failed after a cancel", {
        companyId,
        jobId,
        error: stopped.error
      });
      warnings.push("its running timers were not stopped");
    }

    const sweep = await service.returnPickedRemaindersForJob(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { jobId, userId, companyId }
    );
    if (sweep.error) {
      logger.error("Returning picked material failed after a cancel", {
        companyId,
        jobId,
        error: sweep.error
      });
      warnings.push("its picked material was not returned to stock");
      return { jobId, warning: cancelWarning(warnings) };
    }

    const picks = await cancelOpenPickingListsForJob(ctx.asSystem.pg, {
      jobId,
      companyId,
      userId
    });
    if (picks.error) {
      logger.error("Closing picking lists failed after a cancel", {
        companyId,
        jobId,
        error: picks.error
      });
      warnings.push("its open picking lists were not cancelled");
    }

    return { jobId, warning: cancelWarning(warnings) };
  }
});
/**
 * Pause a job on the floor, and stop the timers running on its operations.
 *
 * @remarks
 * Only a Ready or In Progress job can be paused. A pause is a hold: the job
 * moves to Paused and the timers running on its operations end, in one change,
 * so no time is recorded on it after the pause; their time is posted after.
 * Stopping those timers is confirmed first: without `stopRunningTimers`, a
 * job with running timers is refused as a conflict, nothing changes, and the
 * refusal names each timer. A batch's shared timer
 * keeps running, since it covers other jobs' operations too, and needs no
 * confirmation. The job's operations, picks and schedule stay as they are.
 * When the cost of the stopped timers cannot be posted, the job stays Paused
 * and `warning` says so.
 *
 * @param stopRunningTimers - Confirms that the pause stops the timers running on the job's operations.
 *
 * @mcp
 */
export const pauseJob = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    stopRunningTimers: z.boolean().optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId, stopRunningTimers }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const from = [
      "Ready",
      "In Progress"
    ] as const satisfies readonly JobStatus[];
    const refusal = "Only a Ready or In Progress job can be paused";
    const pausedResult = await Result.tryPromise({
      try: () =>
        service.pauseJobAndStopTimers(ctx.asSystem.pg, {
          jobId,
          companyId,
          userId,
          from,
          confirmed: stopRunningTimers === true
        }),
      catch: (error) => error
    });
    if (pausedResult.isErr()) {
      return new InternalError({
        message: "Failed to pause the job",
        cause: pausedResult.error
      });
    }
    const paused = pausedResult.value;
    if ("notFound" in paused)
      return new NotFoundError({ message: "Job not found" });
    if ("refused" in paused) return new RuleError({ message: refusal });
    if ("unconfirmed" in paused) {
      // A conflict, not a rule: the job page tells it apart from a status
      // refusal and asks the person to confirm.
      return new ConflictError({
        message: service.pauseStopsTimersRefusal(paused.unconfirmed)
      });
    }

    await service.raiseJobStatusMoment({
      id: jobId,
      companyId,
      updatedBy: userId,
      source: "erp",
      updated: true,
      priorStatus: paused.priorStatus,
      status: "Paused"
    });
    let warning: string | null = null;
    const unposted = await service.postStoppedTimers(ctx, paused.ended);
    if (unposted.length > 0) {
      logger.error("Posting stopped timers failed after a pause", {
        companyId,
        jobId,
        reasons: unposted
      });
      warning =
        "The job is paused, but the cost of its stopped timers was not posted.";
    }
    return {
      jobId,
      status: "Paused" as const,
      stoppedTimers: paused.ended.length,
      warning
    };
  }
});

/**
 * The timers running on a job's operations: what pausing the job would stop.
 *
 * @remarks
 * Each timer's operation, work center, type, operator and start time, oldest
 * first. A timer with a `jobOperationBatchId` is a batch's shared timer,
 * which a pause leaves running. A timer `createdBy` "system" is a machine
 * sensor's.
 */
export const getJobRunningTimers = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,

  async run(ctx, { jobId }) {
    const timers = await service.getJobRunningTimers(ctx.asCaller.supabase, {
      jobId,
      companyId: ctx.company.id
    });
    if (timers.error) {
      return new InternalError({
        message: "Failed to read the job's running timers",
        cause: timers.error
      });
    }
    return timers.data;
  }
});

/**
 * Return a Paused job to Ready.
 *
 * @remarks
 * Only a Paused job can be resumed, and it goes back to Ready. It is refused
 * when its item's manufacturing is blocked, and for a Make to Asset job when
 * the item cannot complete to the asset (`makeToAssetItemError`) or the job is
 * on a sales order line. Then, in order: the requirements are recalculated and
 * MRP runs (a failure of either is logged and does not stop the resume), and
 * the status flips.
 *
 * @mcp
 */
export const resumeJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const job = await service.getJobToResume(
      ctx.asCaller.supabase,
      jobId,
      companyId
    );
    if (job.error) {
      return new InternalError({
        message: "Failed to read the job",
        cause: job.error
      });
    }
    if (!job.data) return new NotFoundError({ message: "Job not found" });
    if (job.data.status !== "Paused") {
      return new RuleError({ message: "Only a Paused job can be resumed" });
    }
    if (job.data.item?.itemReplenishment?.manufacturingBlocked) {
      return new RuleError({ message: "Manufacturing is blocked" });
    }
    if (job.data.fixedAssetClassId || job.data.fixedAssetId) {
      const itemError = makeToAssetItemError({
        fixedAssetClassId: job.data.fixedAssetClassId,
        fixedAssetId: job.data.fixedAssetId,
        itemTrackingType: job.data.item?.itemTrackingType,
        quantity: job.data.quantity
      });
      if (itemError) return new RuleError({ message: itemError });
      if (job.data.salesOrderLineId) {
        return new RuleError({
          message:
            "A job linked to a sales order line cannot complete to a fixed asset"
        });
      }
    }

    const recalc = await service.recalculateJobRequirements(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { id: jobId, companyId, userId }
    );
    if (recalc.error) {
      logger.error("Recalculation failed while resuming a job", {
        companyId,
        jobId,
        error: recalc.error
      });
    }
    const mrp = await service.runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
      type: "job",
      id: jobId,
      companyId,
      userId
    });
    if (mrp.error) {
      logger.error("MRP failed while resuming a job", {
        companyId,
        jobId,
        error: mrp.error
      });
    }

    return service.moveJobStatus(ctx, jobId, {
      from: ["Paused"],
      to: "Ready",
      refusal: "Only a Paused job can be resumed"
    });
  }
});

/** Where a reopened job goes back to, by the status it leaves. */
const REOPENED_STATUS = {
  Cancelled: "Draft",
  Completed: "In Progress"
} as const satisfies Partial<Record<JobStatus, JobStatus>>;

/**
 * Reopen a cancelled or completed job.
 *
 * @remarks
 * A Cancelled job goes back to Draft, a Completed one to In Progress; any
 * other status is refused. Leaving a completed state clears the completed
 * date. Nothing that the completion received or consumed is reversed.
 *
 * @mcp
 */
export const reopenJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId }) {
    const job = await ctx.asCaller.supabase
      .from("job")
      .select("status")
      .eq("id", jobId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (job.error) {
      return new InternalError({
        message: "Failed to read the job",
        cause: job.error
      });
    }
    if (!job.data) return new NotFoundError({ message: "Job not found" });
    const status = job.data.status;
    if (status !== "Cancelled" && status !== "Completed") {
      return new RuleError({
        message: "Only a Cancelled or Completed job can be reopened"
      });
    }
    return service.moveJobStatus(ctx, jobId, {
      from: [status],
      to: REOPENED_STATUS[status],
      refusal: "Only a Cancelled or Completed job can be reopened"
    });
  }
});

/**
 * Close a Completed job and write off its remaining WIP as production variance.
 *
 * @remarks
 * Only a Completed job can be closed, and not while an outside processing
 * order line for it is still to receive (receive it or stop receiving the
 * line first). The status flips to Closed, then whatever is left in WIP for
 * the job is written off as production variance (`close-job`; Provisional
 * before the accounting cutover, Posted after). A failed write-off leaves
 * the job Closed and is returned as `warning`.
 *
 * @mcp
 */
export const closeJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId }) {
    const toReceive = await service.outsideProcessingToReceiveRefusal(
      ctx,
      jobId
    );
    if (toReceive) return toReceive;
    const closed = await service.moveJobStatus(ctx, jobId, {
      from: ["Completed"],
      to: "Closed",
      refusal: "Only a Completed job can be closed"
    });
    if (isServiceError(closed)) return closed;

    const writeOff = await run(ctx, "close-job", () =>
      service.closeJob(ctx, { jobId })
    );
    if (isServiceError(writeOff)) {
      logger.error("Failed to write off WIP for closed job", {
        jobId,
        companyId: ctx.company.id,
        error: writeOff
      });
      return {
        ...closed,
        warning: "The job is Closed, but its remaining WIP was not written off"
      };
    }
    return { ...closed, warning: null };
  }
});

/**
 * Complete a job to inventory.
 *
 * @remarks
 * `quantityComplete` is CUMULATIVE: the job's total good quantity so far, not
 * this completion's. `complete_job_to_inventory` receives the difference from
 * what was already received (into `storageUnitId` at `locationId`, else the
 * job's own), backflushes materials, rolls up cost and, for a Make to Asset
 * job, creates the fixed assets. It refuses a quantity of zero or below what
 * was received, a fractional quantity on a serial job, and the Make to Asset
 * rules; its message says what to fix (a `rule` error). When the company
 * requires tracked materials issued, it refuses while a serial or batch
 * material is issued short of its share of `quantityComplete`. Units it takes that
 * have no serial number yet (a deferred serial number timing) are numbered by
 * the same function, so a refused completion spends no numbers. Then the
 * picked material the job did not consume is returned to the warehouse; a
 * failure there leaves the job completed and is returned as `warning`.
 *
 * @mcp
 */
export const completeJob = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    expectedUnitIds: z.array(z.string()).optional(),
    expectedReceiptPreview: z.string().optional(),
    quantityComplete: z.number().min(0),
    locationId: z.string().optional(),
    storageUnitId: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(
    ctx,
    {
      jobId,
      quantityComplete,
      locationId,
      storageUnitId,
      expectedUnitIds,
      expectedReceiptPreview
    }
  ) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // A rework job completes the units it issued and still holds. Read as the
    // caller, like the rest of the completion: the Kysely handle is used only
    // after the job is complete, so its failure never stops a completion.
    const reworkJob = await ctx.asCaller.supabase
      .from("job")
      .select("reworkFromStock")
      .eq("id", jobId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (reworkJob.error) {
      return new InternalError({
        message: "Failed to read the job",
        cause: reworkJob.error
      });
    }
    if (reworkJob.data?.reworkFromStock) {
      const reworkUnits = await ctx.asCaller.supabase
        .from("jobReworkUnit")
        .select("quantity, quantityIssued, quantityScrapped")
        .eq("jobId", jobId)
        .eq("companyId", companyId);
      if (reworkUnits.error) {
        return new InternalError({
          message: "Failed to read the job's rework units",
          cause: reworkUnits.error
        });
      }
      const refusal = reworkCompletionRefusal({
        units: reworkUnits.data.map((unit) => ({
          quantity: Number(unit.quantity),
          quantityIssued: Number(unit.quantityIssued),
          quantityScrapped: Number(unit.quantityScrapped)
        })),
        quantityComplete
      });
      if (refusal) return new RuleError({ message: refusal });
    }

    const scans = await getJobCompletionScanShortfall(ctx.asCaller.supabase, {
      companyId,
      jobId,
      quantityComplete
    });
    if (scans.message) {
      return scans.error
        ? new InternalError({ message: scans.message, cause: scans.error })
        : new RuleError({ message: scans.message });
    }

    // It must NOT write job.quantityShipped: that column is advanced only by
    // post-shipment, and the shipment builder ships quantityComplete less it.
    const args = {
      p_job_id: jobId,
      p_quantity_complete: quantityComplete,
      p_storage_unit_id: storageUnitId,
      p_location_id: locationId,
      p_company_id: companyId,
      p_user_id: userId
    };
    const rpc =
      expectedReceiptPreview !== undefined
        ? await ctx.asCaller.supabase.rpc("complete_job_from_receipt_preview", {
            ...args,
            p_expected_preview: expectedReceiptPreview,
            p_expected_unit_ids: expectedUnitIds
          })
        : expectedUnitIds
          ? await ctx.asCaller.supabase.rpc(
              "complete_job_to_inventory_previewed",
              {
                ...args,
                p_expected_unit_ids: expectedUnitIds
              }
            )
          : await ctx.asCaller.supabase.rpc("complete_job_to_inventory", args);
    if (rpc.error) {
      return new RuleError({
        message:
          expectedReceiptPreview && classify(rpc.error)?.kind === "contention"
            ? "The serials available for this receipt changed. Reopen the Complete dialog and review the units."
            : rpc.error.message || "Failed to complete job",
        cause: rpc.error
      });
    }

    // A re-completion is supported; the job id is the idempotency key, so a
    // repeat collapses rather than counting a second completion.
    trackWorkEvent("job_completed", {
      companyId,
      userId,
      jobId,
      path: "manual"
    });

    // After the RPC: its backflush must consume first. The sweep is
    // idempotent, so a failure is reported and can be re-run.
    const sweep = await service.returnPickedRemaindersForJob(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { jobId, userId, companyId }
    );
    if (sweep.error) {
      logger.error("Returning picked material failed after completion", {
        companyId,
        jobId,
        error: sweep.error
      });
      return {
        jobId,
        warning: "Job completed, but returning picked material failed"
      };
    }
    return { jobId, warning: null };
  }
});

/**
 * Release a batch's Draft / Planned member jobs.
 *
 * @remarks
 * Through the same path as the job page: every one is validated first and ANY
 * problem refuses the whole batch before anything changes.
 * `purchaseOrdersBySupplierId` is the planner's PO choice from the Release
 * dialog; unattended callers (bulk release) send none, and a batch that needs
 * a choice — a supplier with Draft or Planned Outside Processing POs to pick
 * from — is refused so the
 * planner can release it from its dialog. An unattended release of several
 * batches passes `carriedPurchaseOrders`, the PO each supplier went on in an
 * earlier batch of the same release: that supplier stays on it instead of
 * being refused (`startingPurchaseOrders`). The PO map is
 * returned for the next batch, also beside `failure` when a job failed after
 * the checks (the jobs before it are released).
 */
export const releaseBatchMemberJobs = defineServiceFn({
  input: z.object({
    jobIds: z.array(z.string()),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string()).optional(),
    carriedPurchaseOrders: z.record(z.string(), z.string()).optional()
  }),
  permission: Permissions.Production.Batches.Edit,

  async run(
    ctx,
    { jobIds, purchaseOrdersBySupplierId, carriedPurchaseOrders }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const jobs = await client
      .from("job")
      .select("id, status")
      .in("id", [...new Set(jobIds)])
      .eq("companyId", companyId);
    if (jobs.error) {
      return new InternalError({
        message: "Failed to load the batch's jobs",
        cause: jobs.error
      });
    }

    const toRelease = (jobs.data ?? [])
      .filter((job) => isJobBulkReleasable(job.status))
      .map((job) => job.id);
    if (toRelease.length === 0) {
      return {
        releasedJobIds: [] as string[],
        purchaseOrdersBySupplierId: {} as Record<string, string>,
        failure: null
      };
    }

    const readiness = await service.getJobReleaseReadiness(
      client,
      toRelease,
      companyId,
      ctx.asSystem.supabase
    );
    if (readiness.error || !readiness.data) {
      return new InternalError({
        message: "Failed to validate the batch's jobs",
        cause: readiness.error
      });
    }

    const problems = readiness.data.jobs.flatMap((job) =>
      jobReleaseProblems(job).map((problem) => `${job.jobId}: ${problem}`)
    );
    if (problems.length > 0) {
      return new RuleError({
        message: `Fix these jobs before releasing: ${problems.join("; ")}`
      });
    }

    const starting = startingPurchaseOrders(readiness.data.suppliers, {
      chosen: purchaseOrdersBySupplierId,
      carried: carriedPurchaseOrders
    });
    if (starting.suppliersToChoose.size > 0) {
      return new RuleError({
        message:
          "Outside operations need a purchase order choice — open the batch to release it"
      });
    }

    const released = await releaseCheckedJobs(ctx, {
      jobIds: toRelease,
      purchaseOrdersBySupplierId: starting.purchaseOrders
    });
    if (released.isErr()) return released.error;
    // A failure is returned with the PO map: the jobs released before it
    // may have made a PO, and the next batch for that supplier must use it.
    return released.value;
  }
});

/**
 * Release Planned operation batches: release their member jobs and put the batches on the floor.
 *
 * @remarks
 * What the batch drawer's Release and the batches table's Release run. Per
 * Planned batch, in order: release its Draft / Planned member jobs through
 * the job page's checks (any problem refuses the batch untouched), put the
 * batch on the floor, then tell the scheduler. A batch that is not Planned is
 * listed in `skipped`. `purchaseOrdersBySupplierId` is the release dialog's
 * choice; without one, a batch whose suppliers have Draft or Planned Outside
 * Processing purchase orders is refused, except for the PO this release itself made: a supplier's
 * outside operations from every batch go on the one PO the first batch
 * created. `carriedPurchaseOrders` names the POs an earlier call of the same
 * release made; the result returns the map for the next call.
 *
 * @param carriedPurchaseOrders - The PO each supplier went on in an earlier call of the same release, as that call returned it
 *
 * @mcp
 */
export const releaseBatches = defineServiceFn({
  input: z.object({
    batchIds: z.array(z.string()).min(1),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string()).optional(),
    carriedPurchaseOrders: z.record(z.string(), z.string()).optional()
  }),
  permission: Permissions.Production.Batches.Edit,

  async run(
    ctx,
    { batchIds, purchaseOrdersBySupplierId, carriedPurchaseOrders }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const ids = [...new Set(batchIds)];

    const batches = await client
      .from("jobOperationBatch")
      .select("id, readableId, status, workCenterId")
      .in("id", ids)
      .eq("companyId", companyId);
    if (batches.error) {
      return new InternalError({
        message: "Failed to load the batches",
        cause: batches.error
      });
    }

    type BatchRef = { batchId: string; readableId: string };
    const found = new Set(batches.data.map((batch) => batch.id));
    const failed: (BatchRef & { message: string })[] = ids
      .filter((id) => !found.has(id))
      .map((id) => ({ batchId: id, readableId: id, message: "not found" }));
    const skipped: (BatchRef & { status: string })[] = [];
    const planned = batches.data.filter((batch) => {
      if (batch.status === "Planned") return true;
      skipped.push({
        batchId: batch.id,
        readableId: batch.readableId,
        status: batch.status
      });
      return false;
    });
    // The PO each supplier went on so far: a "new" PO the first batch
    // creates is the one the batches after it use.
    const purchaseOrders = {
      ...(purchaseOrdersBySupplierId ?? carriedPurchaseOrders)
    };
    if (planned.length === 0) {
      return {
        released: [],
        failed,
        skipped,
        purchaseOrdersBySupplierId: purchaseOrders
      };
    }

    const members = await client
      .from("jobOperation")
      .select("jobId, jobOperationBatchId")
      .in(
        "jobOperationBatchId",
        planned.map((batch) => batch.id)
      )
      .eq("companyId", companyId);
    if (members.error) {
      return new InternalError({
        message: "Failed to load the batch members",
        cause: members.error
      });
    }
    const jobIdsByBatch = groupBy(
      members.data,
      (op) => op.jobOperationBatchId ?? ""
    );

    const released: BatchRef[] = [];
    for (const batch of planned) {
      const ref = { batchId: batch.id, readableId: batch.readableId };
      const jobs = await releaseBatchMemberJobs(ctx, {
        jobIds: (jobIdsByBatch[batch.id] ?? []).map((op) => op.jobId),
        ...(purchaseOrdersBySupplierId
          ? { purchaseOrdersBySupplierId: purchaseOrders }
          : { carriedPurchaseOrders: purchaseOrders })
      });
      if (jobs.isErr()) {
        failed.push({ ...ref, message: jobs.error.message });
        continue;
      }
      Object.assign(purchaseOrders, jobs.value.purchaseOrdersBySupplierId);
      if (jobs.value.failure) {
        failed.push({ ...ref, message: jobs.value.failure.message });
        continue;
      }

      const result = await service.releaseJobOperationBatch(
        client,
        ctx.asSystem.pg,
        {
          batchId: batch.id,
          companyId,
          userId: ctx.auditUserId
        }
      );
      if (result.error) {
        failed.push({
          ...ref,
          message: getErrorMessage(result.error, "Failed to release")
        });
        continue;
      }

      // After the status flip is persisted: the wave must see the new state.
      await service.notifyScheduleInputsChanged(
        companyId,
        "work-center",
        "batch released",
        batch.workCenterId ?? undefined
      );
      released.push(ref);
    }

    return {
      released,
      failed,
      skipped,
      purchaseOrdersBySupplierId: purchaseOrders
    };
  }
});

/**
 * Move operations to a work center and set their dispatch order on the schedule board.
 *
 * @remarks
 * Writes the priorities (and work center) a drop on the operations board gives
 * one card or several, as one all-or-nothing statement. Every operation must
 * exist and be open, its job unlocked and at the work center's location, and
 * the work center active and running its process; anything else is "Invalid
 * scheduling request". A job or operation that changed between the checks and
 * the write is a `conflict`. When any operation changed work center, the
 * scheduler is told, so the forecast follows; a reorder within one work center
 * only re-sequences the dispatch order.
 *
 * @mcp
 */
export const reorderScheduleOperations = defineServiceFn({
  input: scheduleOperationReorderValidator,
  permission: Permissions.Production.Priorities.Edit,

  async run(ctx, { columnId, updates }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const invalid = () =>
      new RuleError({ message: "Invalid scheduling request" });
    const ids = updates.map((u) => u.id);

    const [operations, workCenter] = await Promise.all([
      client
        .from("jobOperation")
        .select("id, jobId, processId, status, workCenterId")
        .eq("companyId", companyId)
        .in("id", ids),
      client
        .from("workCenter")
        .select("id, active, locationId")
        .eq("id", columnId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (
      operations.error ||
      workCenter.error ||
      !workCenter.data?.active ||
      operations.data.length !== ids.length ||
      operations.data.some(
        (o) => o.status === "Done" || o.status === "Canceled"
      )
    ) {
      return invalid();
    }

    const destination = workCenter.data;
    const jobIds = [...new Set(operations.data.map((o) => o.jobId))];
    const processIds = [...new Set(operations.data.map((o) => o.processId))];
    const [jobs, processes] = await Promise.all([
      client
        .from("job")
        .select("id, locationId, status")
        .eq("companyId", companyId)
        .in("id", jobIds),
      client
        .from("workCenterProcess")
        .select("processId")
        .eq("workCenterId", destination.id)
        .eq("companyId", companyId)
        .in("processId", processIds)
    ]);
    if (
      jobs.error ||
      processes.error ||
      jobs.data.length !== jobIds.length ||
      jobs.data.some(
        (j) => isJobLocked(j.status) || j.locationId !== destination.locationId
      ) ||
      new Set(processes.data.map((p) => p.processId)).size !== processIds.length
    ) {
      return invalid();
    }

    const processByOperation = new Map(
      operations.data.map((o) => [o.id, o.processId])
    );

    const written = await ctx.transaction(async (tx) => {
      // Read again under a lock: a job completed or moved since the first read
      // must not have its operations rescheduled.
      const current = await tx.asSystem.pg
        .selectFrom("job")
        .select(["status", "locationId"])
        .where("companyId", "=", companyId)
        .where("id", "in", jobIds)
        .forShare()
        .execute();
      if (
        current.length !== jobIds.length ||
        current.some(
          (j) =>
            isJobLocked(j.status) || j.locationId !== destination.locationId
        )
      ) {
        return new ConflictError({ message: "Job unavailable" });
      }

      // execution-state write
      const rows = await sql<{ id: string }>`
        UPDATE "jobOperation" AS o
        SET "workCenterId" = ${destination.id},
          "priority" = v."priority"::float8,
          "updatedBy" = ${userId},
          "updatedAt" = ${datetime.timestamp()}
        FROM (VALUES ${sql.join(
          updates.map(
            (u) =>
              sql`(${u.id}, ${u.priority}, ${processByOperation.get(u.id) ?? null})`
          )
        )}) AS v("id", "priority", "processId")
        WHERE o."id" = v."id"
          AND o."processId" IS NOT DISTINCT FROM v."processId"
          AND o."companyId" = ${companyId}
          AND o."status" NOT IN ('Done', 'Canceled')
        RETURNING o."id"
      `.execute(tx.asSystem.pg);
      // An operation that finished, left or changed process since the read:
      // none are written.
      if (rows.rows.length !== ids.length) {
        return new ConflictError({ message: "Operation unavailable" });
      }
    });
    if (written.isErr()) return written.error;

    const workCenterChanged = operations.data.some(
      (o) => o.workCenterId !== destination.id
    );
    if (workCenterChanged) {
      await service.notifyScheduleInputsChanged(
        companyId,
        "work-center",
        "Operation reassigned to a different work center",
        destination.id
      );
    }
    return { workCenterChanged };
  }
});

/**
 * Move a job to a due date and set its dispatch order on the dates board.
 *
 * @remarks
 * `columnId` is a date (`YYYY-MM-DD`) or one of the board's undated columns,
 * which clears the due date. Writes the due date and priority of a job at
 * `locationId` that is not locked; a job elsewhere or locked is a `conflict`.
 * The deadline type follows the date: a dated "No Deadline" or "ASAP" job
 * becomes "Soft Deadline", and an undated Hard or Soft Deadline job becomes
 * "No Deadline".
 * Then the scheduler is told; the debounced wave regenerates the location in
 * due date, then priority, order. A failed notice is logged and not returned.
 *
 * @mcp
 */
export const moveScheduleJob = defineServiceFn({
  input: scheduleJobUpdateValidator,
  permission: Permissions.Production.Priorities.Edit,

  async run(ctx, { id, locationId, columnId, priority }) {
    const companyId = ctx.company.id;
    const dueDate = getDueDateForColumn(columnId);
    if (dueDate === undefined) {
      return new ValidationError({ message: "Invalid form data" });
    }

    const current = await ctx.asCaller.supabase
      .from("job")
      .select("deadlineType")
      .eq("id", id)
      .eq("companyId", companyId)
      .eq("locationId", locationId)
      .not("status", "in", `(${JOB_LOCKED_STATUSES.join(",")})`)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: current.error.message,
        cause: current.error
      });
    }
    if (current.data === null) {
      return new ConflictError({ message: "Job unavailable or locked" });
    }

    // Production → Jobs owns the job; this board's permission is the gate.
    // Written as the system, for this company's unlocked job at the location.
    const { data, error } = await ctx.asSystem.supabase
      .from("job")
      .update({
        dueDate,
        priority,
        deadlineType: service.deadlineTypeForDueDate(
          current.data.deadlineType,
          dueDate
        ),
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", id)
      .eq("companyId", companyId)
      .eq("locationId", locationId)
      .eq("deadlineType", current.data.deadlineType)
      .not("status", "in", `(${JOB_LOCKED_STATUSES.join(",")})`)
      .select("id")
      .maybeSingle();
    if (error)
      return new InternalError({ message: error.message, cause: error });
    if (data === null) {
      return new ConflictError({ message: "Job unavailable or locked" });
    }

    await service.notifyScheduleInputsChanged(
      companyId,
      "reorder",
      "Schedule reordered"
    );
    return { id };
  }
});

/**
 * Record a production event (labor, machine or setup time) on a job operation.
 *
 * @remarks
 * Refused when the operation's job is locked (Completed, Closed or
 * Cancelled) or Paused: a pause saved the time logged so far, and no time is
 * logged on the job until it is resumed. An event sent with an `endTime` is
 * posted to the GL right away
 * (`post-production-event`); when that is skipped or fails the event is still
 * saved and the reason is returned as `postingError`. On a work center set to
 * one job at a time, an entry that leaves Machine time open is refused while
 * another job's machine time runs there; a closed entry is allowed there.
 * The work center must be this company's, and the employee one of its
 * employees, active or not.
 *
 * @mcp
 */
export const createProductionEvent = defineServiceFn({
  input: productionEventValidator,
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { id: _id, ...event }) {
    const foreign = await service.refuseForeignProductionEvent(ctx, event);
    if (foreign) return foreign;
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("job(status)")
      .eq("id", event.jobOperationId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: "Failed to read the operation",
        cause: operation.error
      });
    }
    if (!operation.data)
      return new NotFoundError({ message: "Operation not found" });
    if (isJobLocked(operation.data.job?.status)) {
      return new RuleError({ message: JOB_LOCKED_MESSAGE });
    }

    // A paused job is on hold: the pause saved its time, and none is logged
    // until it is resumed. Both writes read the status under the job's lock.
    if (event.type === "Machine" && event.workCenterId && !event.endTime) {
      const written = await service.writeOpenMachineEvent(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        event: { ...event, workCenterId: event.workCenterId }
      });
      if ("paused" in written)
        return new RuleError({ message: JOB_PAUSED_REFUSAL });
      if ("busy" in written)
        return new ConflictError({ message: written.busy });
      if ("notFound" in written)
        return new NotFoundError({ message: written.notFound });
      return { id: written.id, postingError: null };
    }

    const writtenResult = await Result.tryPromise({
      try: () =>
        service.writeProductionEvent(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          event
        }),
      catch: (error) => error
    });
    if (writtenResult.isErr()) {
      if (service.isSecondOpenTimer(writtenResult.error as { code?: string })) {
        return new RuleError({ message: service.SECOND_OPEN_TIMER_MESSAGE });
      }
      return new InternalError({
        message: "Failed to insert production event",
        cause: writtenResult.error
      });
    }
    const written = writtenResult.value;
    if ("paused" in written)
      return new RuleError({ message: JOB_PAUSED_REFUSAL });
    if ("busy" in written) return new ConflictError({ message: written.busy });
    if ("notFound" in written)
      return new NotFoundError({ message: written.notFound });

    const postingError = event.endTime
      ? await service.postEndedEvent(ctx, written.id)
      : null;
    return { id: written.id, postingError };
  }
});

/**
 * Change a production event's operation, type, employee, work center, times or notes.
 *
 * @remarks
 * Writes the event's operation, type, employee, work center, times and notes.
 * An event that now has an `endTime` is posted to the GL again
 * (`post-production-event` posts the difference from what it posted before);
 * when that is skipped or fails the update still stands and the reason is
 * returned as `postingError`. On a work center set to one job at a time, an
 * entry that leaves Machine time open is refused while another job's machine
 * time runs there; a closed entry is allowed there. Refused when the event's
 * job, or the job of the operation it moves to, is Paused: a pause saved the
 * time logged so far, and none of it changes until the job is resumed. The one
 * change allowed there closes a timer that still runs: only its `endTime` is
 * written, and only while every other field sent matches the stored event, so
 * stopping time is never blocked. The work center must be this company's,
 * and an employee the edit names in place of the stored one must be one of
 * its employees, active or not.
 *
 * @mcp
 */
export const updateProductionEvent = defineServiceFn({
  input: productionEventValidator.safeExtend({
    id: z.string().min(1, { message: "Production event ID is required" })
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, ...event }) {
    const foreign = await service.refuseForeignProductionEvent(ctx, event, id);
    if (foreign) return foreign;
    // A paused job is on hold: the pause saved its time, and none of it
    // changes until it is resumed, on the event's job or the one it moves to.
    // Both writes read the status under the jobs' locks.
    if (event.type === "Machine" && event.workCenterId && !event.endTime) {
      const written = await service.writeOpenMachineEvent(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        id,
        event: { ...event, workCenterId: event.workCenterId }
      });
      if ("paused" in written)
        return new RuleError({ message: JOB_PAUSED_REFUSAL });
      if ("busy" in written)
        return new ConflictError({ message: written.busy });
      if ("notFound" in written)
        return new NotFoundError({ message: written.notFound });
      return { id, postingError: null };
    }

    const writtenResult = await Result.tryPromise({
      try: () =>
        service.writeProductionEvent(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          id,
          event
        }),
      catch: (error) => error
    });
    if (writtenResult.isErr()) {
      if (service.isSecondOpenTimer(writtenResult.error as { code?: string })) {
        return new RuleError({ message: service.SECOND_OPEN_TIMER_MESSAGE });
      }
      return new InternalError({
        message: "Failed to update production event",
        cause: writtenResult.error
      });
    }
    const written = writtenResult.value;
    if ("paused" in written)
      return new RuleError({ message: JOB_PAUSED_REFUSAL });
    if ("busy" in written) return new ConflictError({ message: written.busy });
    if ("notFound" in written)
      return new NotFoundError({ message: written.notFound });

    const postingError = event.endTime
      ? await service.postEndedEvent(ctx, id)
      : null;
    return { id, postingError };
  }
});

/**
 * Start a shop-floor timer on a job operation.
 *
 * @remarks
 * Runs what the MES Start button runs, with the same checks, and records the
 * time against the operator: the signed-in caller, or the `employeeId` an API
 * key names. Refused for
 * Outside Processing, an operation whose job (or batch) is not released to the
 * floor, an operation of a Paused job (its running batch's timer still
 * starts), a work center that does not run the operation's process, a work
 * center blocked for maintenance, a missing required ability, a unit the
 * operation cannot run, and a Machine start on a work center set to one job
 * at a time while another job's machine time runs there. Refused when the
 * company's step order is Block and an earlier step of the operation is not
 * Done or Canceled; under Warn it starts and returns the unfinished steps as
 * `warning`. A Machine timer on a work center ends
 * the work center's other Machine time; those events are posted to the GL, and
 * a posting that is skipped or fails is returned in `postingErrors`.
 *
 * @param jobOperationId - The job operation to start the timer on.
 * @param type - The kind of time: `Setup`, `Labor` or `Machine`.
 * @param workCenterId - The work center the time runs on. Defaults to the operation's work center; another must run the operation's process.
 * @param trackedEntityId - The serial unit to run the timer on. A unit not open at the operation is dropped; on the first operation the timer then runs on the next open unit.
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @returns `id`, the started event, `unitId`, the unit it runs on, and `warning`, set when it started before earlier steps finished.
 *
 * @mcp
 */
export const startOperationTimer = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    type: z.enum(["Setup", "Labor", "Machine"]),
    workCenterId: z.string().optional(),
    trackedEntityId: z.string().optional(),
    ...floorOperatorInput
  }),
  permission: timerStartPermission,

  async run(ctx, input) {
    const floor = await service.floorContext(ctx, input.employeeId);
    const { deps, postingErrors } = service.operationTimerDeps(floor);
    const started = await timer.startOperationTimer(deps, {
      companyId: floor.company.id,
      employeeId: floor.auditUserId,
      jobOperationId: input.jobOperationId,
      type: input.type,
      workCenterId: input.workCenterId,
      trackedEntityId: input.trackedEntityId,
      // The API never asks: under Warn it starts and returns the warning.
      allowOutOfOrder: true
    });
    if (!started.ok) {
      return refusal(started.category, {
        message: started.reason ?? started.message,
        cause: started.cause
      });
    }
    return {
      id: started.eventId,
      unitId: started.unitId,
      postingErrors,
      warning: started.warning
    };
  }
});

/**
 * End a running shop-floor timer and post the ended events to the GL.
 *
 * @remarks
 * Runs what the MES pause button runs. Ends the event on its own work center
 * and type; a Machine event is ended with a press, which ends every open
 * Machine event on the work center. Ends it as the operator: the signed-in
 * caller, or the `employeeId` an API key names. Refused when the event has
 * already ended, and for a Setup or Labor event of another operator (Machine
 * time is the machine's: anyone may end it). Refused without `pauseReasonId`
 * when the company requires a pause reason and has at least one. Each event
 * it ended is posted to the GL, and a posting that is skipped or fails is
 * returned in `postingErrors`.
 *
 * @param productionEventId - The running event, as `production_startOperationTimer` returned it.
 * @param pauseReasonId - Why the timer is paused, from production_getPauseReasonsList. Required when the company requires a pause reason and has at least one.
 * @param notes - A note on the pause, kept on the event.
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @returns `id`, the event, and `endedEventIds`, every event the End ended.
 *
 * @mcp
 */
export const endOperationTimer = defineServiceFn({
  input: z.object({
    productionEventId: z.string().min(1),
    pauseReasonId: z.string().optional(),
    notes: z.string().optional(),
    ...floorOperatorInput
  }),
  permission: timerEndPermission,

  async run(ctx, { productionEventId, pauseReasonId, notes, employeeId }) {
    const floor = await service.floorContext(ctx, employeeId);
    const { deps, postingErrors } = service.operationTimerDeps(floor);
    const ended = await timer.endOperationTimer(deps, {
      companyId: floor.company.id,
      userId: floor.auditUserId,
      eventId: productionEventId,
      pauseReasonId,
      notes
    });
    if (!ended.ok) {
      return refusal(ended.category, {
        message: ended.reason ?? ended.message,
        cause: ended.cause
      });
    }
    return {
      id: productionEventId,
      endedEventIds: ended.endedEventIds,
      postingErrors
    };
  }
});

const jobIdsInput = z.array(z.string()).min(1);

/**
 * Delete Draft and Planned jobs, with their methods, materials and operations.
 *
 * @remarks
 * Deletes the Draft and Planned jobs (and old Due Today and Overdue ones) and
 * skips the rest. The status is part of the DELETE, so a job released since
 * it was selected stays. A job with a production record is skipped too: the
 * record keeps it. Refused when none of the jobs could be deleted. The jobs'
 * methods, materials and operations go with them.
 *
 * @returns `ids`, the jobs deleted, and `skipped`, how many were not.
 *
 * @mcp destructive
 */
export const deleteJobs = defineServiceFn({
  input: z.object({ ids: jobIdsInput }),
  permission: Permissions.Production.Jobs.Full,

  async run(ctx, { ids }) {
    const unique = [...new Set(ids)];
    const deleted: string[] = [];
    let recorded = 0;
    // An `in` filter rides in the request URL, so ids go in groups.
    for (const chunk of chunkArray(unique, 100)) {
      // Left in, one such job's foreign key would fail the whole DELETE.
      const withRecord = await service.getJobIdsWithProductionRecord(
        ctx.asSystem.pg,
        ctx.company.id,
        chunk
      );
      recorded += withRecord.size;
      const deletable = chunk.filter((id) => !withRecord.has(id));
      if (deletable.length === 0) continue;
      const result = await ctx.asCaller.supabase
        .from("job")
        .delete()
        .in("id", deletable)
        .eq("companyId", ctx.company.id)
        .in("status", [...JOB_DELETABLE_STATUSES])
        .select("id");
      if (result.error) {
        return new InternalError({
          message: "Failed to delete the jobs",
          cause: result.error
        });
      }
      deleted.push(...result.data.map((job) => job.id));
    }
    if (deleted.length === 0) {
      return new RuleError({
        message:
          recorded === unique.length
            ? "A job with a production record cannot be deleted"
            : "Only Draft and Planned jobs can be deleted"
      });
    }
    return { ids: deleted, skipped: unique.length - deleted.length };
  }
});

/**
 * Change the item that jobs make and pull their method again from it.
 *
 * @remarks
 * Refused when any job is locked or its method has production, a supplier
 * invoice or a picking list recorded against it, and for a Make to Asset job when the new
 * item cannot complete to the asset (`makeToAssetItemError`, judged at the
 * item's lot size when it has one). Then each job takes the item's unit of
 * measure and model, its lot size as the quantity (when it has one) and the
 * scrap that lot size allows; its root method is re-pulled from the item
 * (`itemToJob`) and its requirements are recalculated in the background.
 *
 * @mcp
 */
export const setJobItem = defineServiceFn({
  input: z.object({ ids: jobIdsInput, itemId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, itemId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const client = ctx.asCaller.supabase;
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;
    const refused = await service.jobMethodReplacementRefusal(
      ctx,
      { jobIds: ids },
      { billOfMaterial: true, billOfProcess: true }
    );
    if (refused) return refused;

    const [item, manufacturing] = await Promise.all([
      client
        .from("item")
        .select("unitOfMeasureCode, modelUploadId, itemTrackingType")
        .eq("id", itemId)
        .eq("companyId", companyId)
        .maybeSingle(),
      client
        .from("itemReplenishment")
        .select("lotSize, scrapPercentage")
        .eq("itemId", itemId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (item.error) {
      return new InternalError({
        message: "Failed to read the item",
        cause: item.error
      });
    }
    if (!item.data) return new NotFoundError({ message: "Item not found" });

    const lotSize = manufacturing.data?.lotSize ?? 0;
    for (const job of jobs) {
      const itemError = makeToAssetItemError({
        ...job,
        itemTrackingType: item.data.itemTrackingType,
        quantity: lotSize === 0 ? job.quantity : lotSize
      });
      if (itemError) return new RuleError({ message: itemError });
    }

    const updatedAt = datetime.timestamp();
    const [itemUpdate, makeMethodUpdate] = await Promise.all([
      client
        .from("job")
        .update({
          itemId,
          unitOfMeasureCode: item.data.unitOfMeasureCode ?? "EA",
          quantity: lotSize === 0 ? undefined : lotSize,
          modelUploadId: item.data.modelUploadId ?? null,
          scrapQuantity: scrapAllowance(
            lotSize,
            manufacturing.data?.scrapPercentage ?? 0
          ),
          updatedBy: userId,
          updatedAt
        })
        .in("id", ids)
        .eq("companyId", companyId),
      client
        .from("jobMakeMethod")
        .update({ itemId, updatedBy: userId, updatedAt })
        .in("jobId", ids)
        .is("parentMaterialId", null)
        .eq("companyId", companyId)
    ]);
    const failed = itemUpdate.error ?? makeMethodUpdate.error;
    if (failed)
      return new InternalError({ message: failed.message, cause: failed });

    for (const id of ids) {
      const method = await service.upsertJobMethod(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        "itemToJob",
        { sourceId: itemId, targetId: id, companyId, userId }
      );
      if (method.error) {
        logger.error("Failed to pull the new item's method onto a job", {
          companyId,
          jobId: id,
          error: method.error
        });
      }
      await trigger("recalculate", {
        type: "jobRequirements",
        id,
        companyId,
        userId
      });
    }
    return { ids };
  }
});

/**
 * Change jobs' due date or deadline type.
 *
 * @remarks
 * Refused when any job is locked. Each job's priority is recalculated among
 * the jobs at its location on the new date (`nextJobPriority`), in one read
 * and one write for every job. A field left out keeps the job's current
 * value; a `dueDate` of null clears it. The two stay in step
 * (`nextJobDeadline`): ASAP and No Deadline clear the date, and a date given
 * to a No Deadline or ASAP job makes it a Soft Deadline. Then the scheduler is
 * told; a failed notice is logged and not returned.
 *
 * @mcp
 */
export const setJobDeadline = defineServiceFn({
  input: z.object({
    ids: jobIdsInput,
    dueDate: z.string().nullable().optional(),
    deadlineType: z.enum(deadlineTypes).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, dueDate, deadlineType }) {
    const companyId = ctx.company.id;
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;
    if (jobs.length === 0) return { ids };

    const moves = jobs.map((job) => ({
      id: job.id,
      locationId: job.locationId,
      ...service.nextJobDeadline(job, { dueDate, deadlineType })
    }));

    // The jobs already on each new date at each location, in one read: a
    // moved job is ranked among them, then joins them for the next.
    const siblings = await ctx.asSystem.pg
      .selectFrom("job")
      .select(["locationId", "dueDate", "priority", "deadlineType"])
      .where("companyId", "=", companyId)
      .where(
        "locationId",
        "in",
        moves.map((move) => move.locationId)
      )
      .where((eb) => {
        const dates = moves.flatMap((move) =>
          move.dueDate ? [move.dueDate] : []
        );
        return eb.or([
          ...(dates.length > 0 ? [eb("dueDate", "in", dates)] : []),
          ...(moves.some((move) => !move.dueDate)
            ? [eb("dueDate", "is", null)]
            : [])
        ]);
      })
      .where(
        "id",
        "not in",
        moves.map((move) => move.id)
      )
      .orderBy("priority", "asc")
      .execute();
    const key = (locationId: string, date: string | null) =>
      `${locationId}\u001f${date ?? ""}`;
    const ranked = groupBy(siblings, (row) => key(row.locationId, row.dueDate));

    const values = moves.map((move) => {
      const onDate = (ranked[key(move.locationId, move.dueDate)] ??= []);
      const priority = service.nextJobPriority(onDate, move.deadlineType);
      onDate.push({ ...move, priority });
      onDate.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
      return sql`(${move.id}, ${move.dueDate}, ${move.deadlineType}, ${priority})`;
    });

    await sql`
      UPDATE "job" AS j
      SET "dueDate" = v."dueDate"::date,
          "deadlineType" = v."deadlineType"::"deadlineType",
          "priority" = v."priority"::numeric,
          "updatedBy" = ${ctx.auditUserId},
          "updatedAt" = ${datetime.timestamp()}
      FROM (VALUES ${sql.join(values)}) AS v("id", "dueDate", "deadlineType", "priority")
      WHERE j."id" = v."id"
        AND j."companyId" = ${companyId}
        AND j."status" NOT IN (${sql.join(JOB_LOCKED_STATUSES.map((status) => sql`${status}`))})
    `.execute(ctx.asSystem.pg);

    // A Draft or Planned job is not on the schedule yet.
    if (jobs.some((job) => SCHEDULED_JOB_STATUSES.includes(job.status))) {
      await service.notifyScheduleInputsChanged(
        companyId,
        "reorder",
        "Job deadline changed"
      );
    }
    return { ids };
  }
});

/**
 * Change jobs' quantity or scrap quantity.
 *
 * @remarks
 * Refused when any job is locked. After the write, each job's requirements
 * are recalculated; the first failure stops there and is returned.
 *
 * @mcp
 */
export const setJobQuantity = defineServiceFn({
  input: z.object({
    ids: jobIdsInput,
    quantity: z.number().min(0).optional(),
    scrapQuantity: z.number().min(0).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, quantity, scrapQuantity }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;

    const update = await ctx.asCaller.supabase
      .from("job")
      .update({
        ...(quantity !== undefined && { quantity }),
        ...(scrapQuantity !== undefined && { scrapQuantity }),
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }

    for (const id of ids) {
      const recalc = await service.recalculateJobRequirements(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { id, companyId, userId }
      );
      if (recalc.error) {
        return new InternalError({
          message: "Failed to recalculate job requirements",
          cause: recalc.error
        });
      }
    }
    return { ids };
  }
});

/**
 * Link jobs to a sales order line, or unlink them.
 *
 * @remarks
 * Refused when any job is locked. A line links the jobs to its order and its
 * order's customer; a line of a completed or cancelled order is refused, and
 * so is linking a job that consumes to a project or receives into project
 * stock.
 * `null` clears the order and line and leaves the customer.
 *
 * @mcp
 */
export const setJobSalesOrderLine = defineServiceFn({
  input: z.object({
    ids: jobIdsInput,
    salesOrderLineId: z.string().nullable()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, salesOrderLineId }) {
    const companyId = ctx.company.id;
    const client = ctx.asCaller.supabase;
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;

    let link = { salesOrderId: null, salesOrderLineId: null } as {
      salesOrderId: string | null;
      salesOrderLineId: string | null;
      customerId?: string | null;
    };
    if (salesOrderLineId) {
      if (jobs.some((job) => job.consumeToProject)) {
        return new RuleError({
          message:
            "A job that consumes to a project cannot be linked to a sales order line"
        });
      }
      if (jobs.some((job) => job.receiveToProjectStock)) {
        return new RuleError({
          message:
            "A job that receives into project stock cannot be linked to a sales order line"
        });
      }
      const line = await client
        .from("salesOrderLine")
        .select("id, salesOrderId, salesOrder(customerId, status)")
        .eq("id", salesOrderLineId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (line.error || !line.data) {
        return new NotFoundError({
          message: "Sales order line not found",
          cause: line.error
        });
      }
      if (isSalesOrderClosed(line.data.salesOrder?.status)) {
        return new RuleError({
          message: "Cannot link a job to a completed or cancelled sales order"
        });
      }
      link = {
        salesOrderId: line.data.salesOrderId,
        salesOrderLineId: line.data.id,
        customerId: line.data.salesOrder?.customerId ?? null
      };
    }

    const update = await client
      .from("job")
      .update({
        ...link,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Set or clear the charge number (project and project element) of Draft or Planned jobs.
 *
 * @remarks
 * Refused when any job is locked, and once any job is released (only Draft
 * and Planned jobs): issued material and labor already carry the charge
 * number. The project must be this company's and the element one of its
 * elements. Consume to project is cleared when there is no project or it is
 * Statistical; receive to project stock is cleared when the project has no
 * project stock.
 *
 * @param ids - The jobs to change.
 * @param projectId - The project, or null to clear the charge number.
 * @param projectElementId - One of the project's elements, or null.
 *
 * @mcp
 */
export const setJobChargeNumber = defineServiceFn({
  input: z.object({
    ids: jobIdsInput,
    projectId: z.string().nullable(),
    projectElementId: z.string().nullable()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, projectId, projectElementId }) {
    const companyId = ctx.company.id;
    const client = ctx.asCaller.supabase;
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;

    // The charge number is chosen before release; after that, issued
    // material and labor already carry it.
    if (
      jobs.some((job) => job.status !== "Draft" && job.status !== "Planned")
    ) {
      return new RuleError({
        message: "The charge number is fixed once the job is released"
      });
    }
    const chargeRefusal = await service.jobChargeNumberRefusal(ctx, client, {
      projectId: projectId || null,
      projectElementId: projectElementId || null
    });
    if (chargeRefusal) return chargeRefusal;

    const project = projectId
      ? await client
          .from("project")
          .select("costTreatment, projectStock")
          .eq("id", projectId)
          .eq("companyId", companyId)
          .single()
      : null;
    if (project?.error) {
      return new InternalError({
        message: "Failed to read the project",
        cause: project.error
      });
    }
    const keepsConsume =
      !!project?.data && project.data.costTreatment !== "Statistical";
    const keepsProjectStock = !!project?.data?.projectStock;

    const update = await client
      .from("job")
      .update({
        projectId: projectId || null,
        projectElementId: projectElementId || null,
        // No project, or one with no account: nothing to consume to.
        ...(keepsConsume ? {} : { consumeToProject: false }),
        // No project, or one without project stock: nothing to receive into.
        ...(keepsProjectStock ? {} : { receiveToProjectStock: false }),
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Change jobs' customer, job number, location, storage unit, start date or unit of measure.
 *
 * @remarks
 * Refused when any job is locked. A field left out is unchanged; null clears
 * the customer, storage unit or start date. The job number, location and
 * unit of measure cannot be cleared. Nothing is recalculated or rescheduled.
 *
 * @mcp
 */
export const setJobFields = defineServiceFn({
  input: z.object({
    ids: jobIdsInput,
    customerId: z.string().nullable().optional(),
    jobId: z.string().min(1).optional(),
    locationId: z.string().min(1).optional(),
    storageUnitId: z.string().nullable().optional(),
    startDate: z.string().nullable().optional(),
    unitOfMeasureCode: z.string().min(1).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { ids, ...fields }) {
    const jobs = await service.readUnlockedJobs(ctx, ids);
    if (isServiceError(jobs)) return jobs;

    // An empty value clears a column; a field left out stays out of the
    // JSON body, so its column keeps its value.
    const cleared = (value: string | null | undefined) =>
      value === undefined ? undefined : value || null;
    const update = await ctx.asCaller.supabase
      .from("job")
      .update({
        customerId: cleared(fields.customerId),
        jobId: fields.jobId,
        locationId: fields.locationId,
        storageUnitId: cleared(fields.storageUnitId),
        startDate: cleared(fields.startDate),
        unitOfMeasureCode: fields.unitOfMeasureCode,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/** The `custom-*` fields of a form, by field id (`setCustomFields`). */
const customFieldsInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

/**
 * Save a job's item, quantities, dates, deadline, location, unit of measure, customer, model and Make to Asset target.
 *
 * @remarks
 * Refused when the job is locked. The asset class or asset must be this
 * company's, and the item must be able to complete to it
 * (`makeToAssetItemError`). The charge number is checked as in `createJob`. A
 * job that consumes to its project is checked against the project's budget:
 * its new amount is quantity × the item's unit cost less the job's cost
 * already in the project ledger. Block refuses the save, Warn saves and
 * returns the overrun as `budgetNote`. A changed date or deadline type
 * re-ranks the job's priority. Then the job's requirements are recalculated;
 * a failure there is returned after the details are saved.
 *
 * @mcp
 */
export const updateJobDetails = defineServiceFn({
  input: jobValidator.safeExtend({
    id: z.string(),
    customFields: customFieldsInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, customFields, ...job }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const jobs = await service.readUnlockedJobs(ctx, [id]);
    if (isServiceError(jobs)) return jobs;
    if (jobs.length === 0)
      return new NotFoundError({ message: "Job not found" });

    const owned = await service.requireOwnRecords(ctx, [
      ["fixedAssetClass", job.fixedAssetClassId, "fixed asset class"],
      ["fixedAsset", job.fixedAssetId, "fixed asset"]
    ]);
    if (owned) return owned;

    const chargeRefusal = await service.jobChargeNumberRefusal(
      ctx,
      ctx.asSystem.supabase,
      job
    );
    if (chargeRefusal) return chargeRefusal;

    if (job.fixedAssetClassId || job.fixedAssetId) {
      const item = await ctx.asCaller.supabase
        .from("item")
        .select("itemTrackingType")
        .eq("id", job.itemId)
        .eq("companyId", companyId)
        .maybeSingle();
      const itemError = makeToAssetItemError({
        ...job,
        itemTrackingType: item.data?.itemTrackingType
      });
      if (itemError) return new RuleError({ message: itemError });
    }

    const budget = await service.jobBudgetCheck(ctx, { ...job, jobId: id });
    if (budget.refusal) return budget.refusal;

    const result = await service.updateJob(ctx.asCaller.supabase, {
      id,
      companyId,
      quantity: job.quantity,
      scrapQuantity: job.scrapQuantity,
      itemId: job.itemId,
      dueDate: job.dueDate || null,
      startDate: job.startDate || null,
      deadlineType: job.deadlineType,
      locationId: job.locationId,
      unitOfMeasureCode: job.unitOfMeasureCode,
      customerId: job.customerId || null,
      modelUploadId: job.modelUploadId || null,
      fixedAssetClassId: job.fixedAssetClassId || null,
      fixedAssetId: job.fixedAssetId || null,
      projectId: job.projectId || null,
      projectElementId: job.projectElementId || null,
      consumeToProject: job.consumeToProject,
      receiveToProjectStock: job.receiveToProjectStock,
      ...(customFields && { customFields }),
      updatedBy: userId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to update job",
        cause: result.error
      });
    }

    const recalculate = await service.recalculateJobRequirements(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { id, companyId, userId }
    );
    if (recalculate.error) {
      return new InternalError({
        message: "Failed to recalculate job requirements",
        cause: recalculate.error
      });
    }
    return { id, ...(budget.note && { budgetNote: budget.note }) };
  }
});

/**
 * Configure a job: save its configuration and rebuild its method from it.
 *
 * @remarks
 * Saves `configuration` on the job, re-pulls the root method from the job's
 * item with that configuration (`itemToJob`), and recalculates the job's
 * requirements in the background. Refused when the job's method has
 * production, a supplier invoice or a picking list recorded against it.
 *
 * @mcp
 */
export const configureJob = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    configuration: z.record(z.string(), z.unknown())
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId, configuration }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const client = ctx.asCaller.supabase;
    const unlocked = await service.requireJob(ctx, jobId);
    if (isServiceError(unlocked)) return unlocked;
    const refused = await service.jobMethodReplacementRefusal(
      ctx,
      { jobIds: [jobId] },
      { billOfMaterial: true, billOfProcess: true }
    );
    if (refused) return refused;
    const [result, job] = await Promise.all([
      requireAffected(
        client
          .from("job")
          .update({
            configuration: configuration as Json,
            updatedAt: datetime.timestamp(),
            updatedBy: userId
          })
          .eq("id", jobId)
          .eq("companyId", companyId)
          .select("id")
      ),
      client
        .from("job")
        .select("itemId")
        .eq("id", jobId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (result.error) {
      return new InternalError({
        message: "Failed to update job",
        cause: result.error
      });
    }
    if (job.error)
      return new InternalError({
        message: "Failed to get job",
        cause: job.error
      });
    if (!job.data) return new NotFoundError({ message: "Job not found" });

    const method = await service.upsertJobMethod(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      "itemToJob",
      {
        sourceId: job.data.itemId,
        targetId: jobId,
        companyId,
        userId,
        configuration
      }
    );
    if (method.error) {
      return new InternalError({
        message: "Failed to update job method",
        cause: method.error
      });
    }

    await trigger("recalculate", {
      type: "jobRequirements",
      id: jobId,
      companyId,
      userId
    });
    return { jobId };
  }
});
/**
 * Create several jobs for one item, splitting a total quantity.
 *
 * @remarks
 * `totalQuantity` is split into jobs of `quantityPerJob`, the last taking the
 * remainder. With both due dates, the jobs' due dates are spread between them
 * (`spreadDueDates`); with only the first, every job is due then. The item,
 * location, customer and model must be this company's. Every job takes the
 * item's default storage unit at the location and its method; their
 * requirements are recalculated in the background. It stops at the first job
 * that cannot be created; the jobs before it stay.
 *
 * @mcp
 */
export const createJobs = defineServiceFn({
  input: bulkJobValidator.extend({ customFields: customFieldsInput }),
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, input) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const {
      dueDateOfFirstJob,
      dueDateOfLastJob,
      totalQuantity,
      quantityPerJob,
      configuration: configStr,
      ...job
    } = input;

    const configuration = service.parseConfiguration(configStr);

    const refusal = await jobCreationRefusal(ctx, job);
    if (refusal) return refusal;

    const jobs = Math.ceil(totalQuantity / quantityPerJob);
    const quantityOfLastJob = totalQuantity - (jobs - 1) * quantityPerJob;
    const dueDates = service.spreadDueDates(
      jobs,
      dueDateOfFirstJob,
      dueDateOfLastJob
    );
    const storageUnitId = await getDefaultStorageUnitForJob(
      ctx.asSystem.supabase,
      job.itemId,
      job.locationId,
      companyId
    );

    const jobIds: string[] = [];
    let failed: unknown = null;
    for (let i = 0; i < jobs; i++) {
      const created = await service.insertJob(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        {
          ...job,
          quantity: i === jobs - 1 ? quantityOfLastJob : quantityPerJob,
          dueDate: dueDates[i]?.split("T")[0],
          storageUnitId: storageUnitId ?? undefined,
          configuration,
          companyId,
          createdBy: userId
        },
        { skipRecalculate: true, source: "bulk" }
      );
      if (created.error || !created.data) {
        failed = created.error ?? new Error("No job was returned");
        break;
      }
      jobIds.push(created.data.id);
    }

    // The jobs created before a failure stay, so they are recalculated too.
    if (jobIds.length > 0) {
      await batchTrigger(
        "recalculate",
        jobIds.map((id) => ({
          payload: { type: "jobRequirements", id, companyId, userId }
        }))
      );
    }
    if (failed)
      return new InternalError({
        message: "Failed to insert job",
        cause: failed
      });
    return { jobIds };
  }
});

/**
 * Create a job for an item, with the item's method and requirements.
 *
 * @remarks
 * The item, location, customer, model, and fixed-asset class or asset must be
 * this company's. Refused for an item an unreleased change notice holds (the
 * job would take its draft method) and for a Make to Asset job whose item
 * cannot complete to an asset. The charge number (`projectId`,
 * `projectElementId`) must be this company's project and one of its elements;
 * a job that consumes to the project needs an Expense or Contract project, and
 * one that receives into project stock a project with project stock. A job
 * that consumes to its project is checked against the project's budget
 * (quantity × the item's unit cost): Block refuses it, Warn creates it and
 * returns the overrun as `budgetNote`. The job takes the item's method and its
 * requirements are calculated.
 *
 * @mcp
 */
export const createJob = defineServiceFn({
  input: jobValidator.safeExtend({ customFields: customFieldsInput }),
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { id: _id, configuration: configStr, ...job }) {
    const companyId = ctx.company.id;

    const configuration = service.parseConfiguration(configStr);

    const refusal = await jobCreationRefusal(ctx, job);
    if (refusal) return refusal;

    const chargeRefusal = await service.jobChargeNumberRefusal(
      ctx,
      ctx.asSystem.supabase,
      job
    );
    if (chargeRefusal) return chargeRefusal;

    const budget = await service.jobBudgetCheck(ctx, job);
    if (budget.refusal) return budget.refusal;

    const created = await service.insertJob(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        ...job,
        jobId: job.jobId || undefined,
        fixedAssetClassId: job.fixedAssetClassId || null,
        fixedAssetId: job.fixedAssetId || null,
        projectId: job.projectId || null,
        projectElementId: job.projectElementId || null,
        consumeToProject: job.consumeToProject,
        receiveToProjectStock: job.receiveToProjectStock,
        configuration,
        companyId,
        createdBy: ctx.auditUserId
      },
      { source: "erp" }
    );
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to insert job",
        cause: created.error
      });
    }
    return {
      jobId: created.data.id,
      ...(budget.note && { budgetNote: budget.note })
    };
  }
});

/**
 * Create a job that reworks units already in stock.
 *
 * @remarks
 * The job takes the serials, lot quantities or untracked quantities in
 * `units`, all of its item, and returns them to stock when it completes. With
 * `methodCorrectionId` its routing is that correction of the item's method;
 * otherwise it starts with none. It never gets the item's make method.
 */
export const createReworkJob = defineServiceFn({
  input: reworkJobValidator.safeExtend({ customFields: customFieldsInput }),
  permission: Permissions.Production.Jobs.Create,

  async run(
    ctx,
    {
      id: _id,
      configuration: _configuration,
      units,
      methodCorrectionId,
      ...job
    }
  ) {
    const companyId = ctx.company.id;

    const refusal = await jobCreationRefusal(ctx, job);
    if (refusal) return refusal;

    const created = await service.insertJob(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        ...job,
        jobId: job.jobId || undefined,
        fixedAssetClassId: null,
        fixedAssetId: null,
        projectId: job.projectId || null,
        projectElementId: job.projectElementId || null,
        consumeToProject: false,
        receiveToProjectStock: false,
        reworkFromStock: true,
        companyId,
        createdBy: ctx.auditUserId
      },
      { source: "erp", skipMethod: true }
    );
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to insert job",
        cause: created.error
      });
    }
    const jobId = created.data.id;

    const saved = await Result.tryPromise({
      try: () =>
        ctx.asSystem.pg.transaction().execute(async (trx) => {
          await service.replaceReworkUnits(trx, {
            jobId,
            itemId: job.itemId,
            units,
            companyId,
            userId: ctx.auditUserId
          });
          if (methodCorrectionId) {
            await service.insertReworkJobRouting(trx, {
              jobId,
              itemId: job.itemId,
              methodCorrectionId,
              quantity: job.quantity,
              companyId,
              userId: ctx.auditUserId
            });
          }
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      // The job and its units are one record: a refused unit takes back the job.
      await ctx.asSystem.pg
        .deleteFrom("job")
        .where("id", "=", jobId)
        .where("companyId", "=", companyId)
        .where("status", "in", ["Draft", "Planned"])
        .execute();
      const error = saved.error;
      if (error instanceof ValidationError) return error;
      const refused = service.ruleRefusal(error);
      if (refused) return refused;
      throw error;
    }
    return { jobId };
  }
});

/**
 * Scrap a unit a rework job holds, when its rework failed. Its issued cost
 * leaves WIP for scrap; the rework spent on it stays for the units received.
 */
export const scrapReworkUnit = defineServiceFn({
  input: z.object({
    jobReworkUnitId: z.string().min(1),
    quantity: z.number().positive()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobReworkUnitId, quantity }) {
    const companyId = ctx.company.id;
    const scrapped = await Result.tryPromise({
      try: () =>
        ctx.asSystem.pg.transaction().execute((trx) =>
          scrapJobReworkUnit(trx, {
            jobReworkUnitId,
            quantity,
            companyId,
            userId: ctx.auditUserId
          })
        ),
      catch: (error) => error
    });
    if (scrapped.isErr()) {
      const error = scrapped.error;
      if (error instanceof ValidationError || error instanceof NotFoundError) {
        return error;
      }
      const refused = service.ruleRefusal(error);
      if (refused) return refused;
      throw error;
    }
    return scrapped.value;
  }
});

/** Replace the units of a rework job that is not released yet. */
export const setJobReworkUnits = defineServiceFn({
  input: z.object({ jobId: z.string().min(1), units: reworkUnitsInput }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId, units }) {
    const companyId = ctx.company.id;
    const job = await ctx.asSystem.pg
      .selectFrom("job")
      .select(["itemId", "reworkFromStock"])
      .where("id", "=", jobId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!job) return new NotFoundError({ message: "Job not found" });
    if (!job.reworkFromStock) {
      return new ValidationError({
        message: "Only a rework job takes rework units"
      });
    }
    const saved = await Result.tryPromise({
      try: () =>
        ctx.asSystem.pg.transaction().execute(async (trx) => {
          await service.replaceReworkUnits(trx, {
            jobId,
            itemId: job.itemId,
            units,
            companyId,
            userId: ctx.auditUserId
          });
          // A rework job's quantity is its units' total.
          await trx
            .updateTable("job")
            .set({
              quantity: units.reduce((sum, unit) => sum + unit.quantity, 0),
              updatedBy: ctx.auditUserId,
              updatedAt: sql`now()`
            })
            .where("id", "=", jobId)
            .where("companyId", "=", companyId)
            .execute();
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      const refused = service.ruleRefusal(saved.error);
      if (refused) return refused;
      throw saved.error;
    }
    return { jobId };
  }
});

/** Which parts of a method a Get Method copies. */
const methodPartsInput = z.object({
  billOfMaterial: z.boolean(),
  billOfProcess: z.boolean(),
  parameters: z.boolean(),
  tools: z.boolean(),
  steps: z.boolean(),
  workInstructions: z.boolean()
});
/**
 * Overwrite a job's method with an item's make method, a quote line's method or another job's.
 *
 * @remarks
 * Copies the chosen parts (bill of material, bill of process and, with it,
 * parameters, tools, steps and work instructions) of `sourceId` onto job
 * `targetId`, using the item's make method version `versionId` when given and
 * `configuration` for a configurable item. Then the job's requirements and
 * operation dependencies are recalculated. Refused when the operations or
 * materials it replaces have production, a supplier invoice or a picking list
 * recorded against them.
 *
 * @mcp
 */
export const copyMethodToJob = defineServiceFn({
  input: z.object({
    type: z.enum(["item", "quoteLine", "job"]),
    sourceId: z.string(),
    targetId: z.string(),
    versionId: z.string().optional(),
    parts: methodPartsInput,
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { type, configuration, ...method }) {
    const job = await service.requireJob(ctx, method.targetId);
    if (isServiceError(job)) return job;
    const refused = await service.jobMethodReplacementRefusal(
      ctx,
      { jobIds: [method.targetId] },
      method.parts
    );
    if (refused) return refused;

    const copied = await service.upsertJobMethod(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      type === "item"
        ? "itemToJob"
        : type === "job"
          ? "jobToJob"
          : "quoteLineToJob",
      {
        ...method,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        ...(type === "item" && configuration && { configuration })
      }
    );
    if (copied.error) {
      return new InternalError({
        message: copied.error.message ?? "Failed to get job method",
        cause: copied.error
      });
    }

    const recalculated = await service.recalculateJob(ctx, method.targetId);
    if (recalculated) return recalculated;
    return { jobId: method.targetId };
  }
});

/**
 * Overwrite a made sub-assembly's method on a job with an item's make method.
 *
 * @remarks
 * `targetId` is the job material's make method. Copies the chosen parts of
 * item `sourceId`'s make method (version `versionId` when given, with
 * `configuration` for a configurable item) into it. Refused when the
 * operations or materials it replaces have production, a supplier invoice or
 * a picking list recorded against them.
 *
 * @mcp
 */
export const copyMethodToMaterial = defineServiceFn({
  input: z.object({
    sourceId: z.string(),
    targetId: z.string(),
    versionId: z.string().optional(),
    parts: methodPartsInput,
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, method) {
    const target = await ctx.asCaller.supabase
      .from("jobMakeMethod")
      .select("jobId")
      .eq("id", method.targetId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (target.error) {
      return new InternalError({
        message: "Failed to read the method",
        cause: target.error
      });
    }
    if (!target.data)
      return new NotFoundError({ message: "Make method not found" });
    const job = await service.requireJob(ctx, target.data.jobId);
    if (isServiceError(job)) return job;
    const refused = await service.jobMethodReplacementRefusal(
      ctx,
      { jobIds: [target.data.jobId], jobMakeMethodId: method.targetId },
      method.parts
    );
    if (refused) return refused;

    const copied = await service.upsertJobMaterialMakeMethod(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { ...method, companyId: ctx.company.id, userId: ctx.auditUserId }
    );
    if (copied.error) {
      return new InternalError({
        message:
          copied.error.message ?? "Failed to update method from job method",
        cause: copied.error
      });
    }
    return { jobMakeMethodId: method.targetId };
  }
});

/** A job material as JSON: `jobMaterialValidator`'s parsed shape. */
const jobMaterialInput = z.object({
  jobId: z.string(),
  jobMakeMethodId: z.string(),
  jobOperationId: z.string().optional(),
  itemId: z.string(),
  itemType: z.enum(methodItemType),
  methodType: z.enum(methodType),
  description: z.string(),
  kit: z.boolean(),
  order: z.number().min(0),
  quantity: z.number().min(0),
  requiresBatchTracking: z.boolean(),
  requiresSerialTracking: z.boolean(),
  unitCost: z.number().min(0),
  unitOfMeasureCode: z.string(),
  storageUnitId: z.string().optional(),
  customFields: customFieldsInput
});

/**
 * Add a material to a job's method.
 *
 * @remarks
 * The make method, and the operation when one is given, must be this job's.
 * A Make to Order material pulls its item's method into its own make method.
 * When the job is already released (not Draft or Planned), the method's
 * requirements and the job's operation dependencies are recalculated; a
 * Draft or Planned job's estimates fill in at release.
 *
 * @mcp
 */
export const createJobMaterial = defineServiceFn({
  // The bill of material sends its new row's id, so the row keeps its key;
  // without one the table makes it.
  input: jobMaterialInput.extend({ id: z.string().min(1).optional() }),
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { id, jobId, jobMakeMethodId, jobOperationId, ...material }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const [job, parents] = await Promise.all([
      service.requireJob(ctx, jobId),
      service.requireJobChildren(ctx, jobId, { jobMakeMethodId })
    ]);
    if (isServiceError(job)) return job;
    if (parents) return parents;

    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { method: jobMakeMethodId },
      changes: [
        {
          op: "create",
          entity: "material",
          ref: "material",
          ...(id ? { id } : {}),
          ...(jobOperationId ? { parent: { id: jobOperationId } } : {}),
          fields: service.methodRowFields(material, [], { create: !id })
        }
      ],
      message: `Add material ${material.description}`
    });
    if (isServiceError(committed)) return committed;
    const materialId = committed.created.material?.id ?? id!;

    if (material.methodType === "Make to Order") {
      const pulled = await service.pullJobMaterialMakeMethod(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        {
          jobMaterialId: materialId,
          itemId: material.itemId,
          companyId,
          userId
        }
      );
      if (pulled.error) {
        return new InternalError({
          message: "Failed to insert job material make method",
          cause: pulled.error
        });
      }
    }

    if (!["Draft", "Planned"].includes(job.status ?? "")) {
      const recalculated = await service.recalculateMaterialMethod(ctx, {
        jobId,
        jobMakeMethodId,
        dependencies: true
      });
      if (recalculated) return recalculated;
    }
    return { id: materialId };
  }
});

/**
 * Update a material of a job's method.
 *
 * @remarks
 * The material must be on this job and make method, and the operation, when
 * given, on this job; the material never moves to another job or method.
 * Changing it INTO Make to Order pulls its item's method (a material that was
 * already Make to Order keeps its edited method). Then the method's
 * requirements are recalculated, and for a Make to Order material on an
 * operation the job's operation dependencies too.
 *
 * @mcp
 */
export const updateJobMaterial = defineServiceFn({
  input: jobMaterialInput.extend({ id: z.string() }),
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { id, jobId, jobMakeMethodId, jobOperationId, ...material }) {
    const companyId = ctx.company.id;
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const existing = await ctx.asSystem.supabase
      .from("jobMaterial")
      .select("methodType, jobOperationId")
      .eq("id", id)
      .eq("jobId", jobId)
      .eq("jobMakeMethodId", jobMakeMethodId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (existing.error) {
      return new InternalError({
        message: "Failed to load job material",
        cause: existing.error
      });
    }
    if (!existing.data)
      return new NotFoundError({ message: "Job material not found" });
    const wasMakeToOrder = existing.data.methodType === "Make to Order";

    const changes: MethodRowChange[] = [
      {
        op: "update",
        entity: "material",
        id,
        fields: service.methodRowFields(material, [])
      }
    ];
    if ((jobOperationId ?? null) !== existing.data.jobOperationId) {
      changes.push({
        op: "move",
        entity: "material",
        id,
        to: { operation: jobOperationId ? { id: jobOperationId } : null }
      });
    }
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { method: jobMakeMethodId },
      changes,
      message: `Update material ${material.description}`
    });
    if (isServiceError(committed)) return committed;

    const makeToOrder = material.methodType === "Make to Order";
    if (makeToOrder && !wasMakeToOrder) {
      const pulled = await service.pullJobMaterialMakeMethod(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        {
          jobMaterialId: id,
          itemId: material.itemId,
          companyId,
          userId: ctx.auditUserId
        }
      );
      if (pulled.error) {
        return new InternalError({
          message: "Failed to insert job material make method",
          cause: pulled.error
        });
      }
    }

    const recalculated = await service.recalculateMaterialMethod(ctx, {
      jobId,
      jobMakeMethodId,
      dependencies: makeToOrder && !!jobOperationId
    });
    if (recalculated) return recalculated;
    return { id, methodType: material.methodType };
  }
});
/**
 * Remove a material from a job's method.
 *
 * @remarks
 * Deletes the material (a Make to Order material's make method goes with
 * it), then recalculates the job's operation dependencies.
 *
 * @mcp destructive
 */
export const deleteJobMaterial = defineServiceFn({
  input: z.object({ jobId: z.string(), id: z.string() }),
  permission: Permissions.Production.Jobs.Full,

  async run(ctx, { jobId, id }) {
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const material = await ctx.asCaller.supabase
      .from("jobMaterial")
      .select("jobMakeMethodId")
      .eq("id", id)
      .eq("jobId", jobId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (material.error) {
      return new InternalError({
        message: "Failed to delete job material",
        cause: material.error
      });
    }
    if (!material.data)
      return new NotFoundError({ message: "Job material not found" });
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { method: material.data.jobMakeMethodId },
      changes: [{ op: "delete", entity: "material", id }],
      message: "Delete material"
    });
    if (isServiceError(committed)) return committed;
    const recalculated = await service.recalculateJob(ctx, jobId, {
      requirements: false
    });
    if (recalculated) return recalculated;
    return { id };
  }
});

/**
 * Remove several materials from a job's methods.
 *
 * @remarks
 * The bill of material's Delete Selected: `deleteJobMaterial` for many rows,
 * with the job's operation dependencies recalculated once.
 */
export const deleteJobMaterials = defineServiceFn({
  input: z.object({ jobId: z.string(), ids: z.array(z.string()).min(1) }),
  permission: Permissions.Production.Jobs.Full,

  async run(ctx, { jobId, ids }) {
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const materials = await ctx.asCaller.supabase
      .from("jobMaterial")
      .select("id, jobMakeMethodId")
      .in("id", ids)
      .eq("jobId", jobId)
      .eq("companyId", ctx.company.id);
    if (materials.error) {
      return new InternalError({
        message: "Failed to delete job materials",
        cause: materials.error
      });
    }
    const committed = await service.commitJobMethodLevels(
      ctx,
      materials.data,
      (id) => ({ op: "delete", entity: "material", id }),
      "Delete materials"
    );
    if (committed) return committed;
    const recalculated = await service.recalculateJob(ctx, jobId, {
      requirements: false
    });
    if (recalculated) return recalculated;
    return { ids };
  }
});

// The bill of process form requires times, units and rates; the API fills a
// new operation's from its work center or process, and an update leaves out
// what it was not sent.
const jobOperationFields = baseJobOperationValidator.extend({
  description: baseJobOperationValidator.shape.description.describe(
    jobOperationDescriptionNote
  ),
  workCenterId: zfd.text(z.string().optional()),
  jobId: z.string(),
  customFields: customFieldsInput
});
const jobOperationInput = jobOperationFields.refine(...inspectionPlanRequired);
// A new operation's id is optional: the table makes one. The bill of process
// sends its own, so the row it shows before the save keeps its key.
const newJobOperationInput = jobOperationFields
  .extend({ id: z.string().min(1).optional() })
  .refine(...inspectionPlanRequired);

/**
 * Add an operation to a job's method.
 *
 * @remarks
 * The make method must be this job's. Times, units and rates left out are
 * filled as the bill of process form fills them: from the work center, else
 * the process's default standard factor and the average of its active work
 * centers, with times 0; an outside operation's minimum cost and lead time
 * come from its supplier process. Then the method's requirements and the
 * job's operation dependencies are recalculated.
 *
 * @mcp
 */
export const createJobOperation = defineServiceFn({
  input: newJobOperationInput,
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, input) {
    const operation = await withOperationStandards(ctx, input);
    if (isServiceError(operation)) return operation;
    const { id, jobId, jobMakeMethodId, ...fields } =
      normalizeOperationSourceIds(operation);
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const parents = await service.requireJobChildren(ctx, jobId, {
      jobMakeMethodId
    });
    if (parents) return parents;
    // Copying a procedure into the operation is a method copy: it needs Edit.
    if (fields.procedureId && !ctx.can(service.getMethodPermission)) {
      return new ForbiddenError({
        message: "Adding an operation from a procedure needs Edit on Jobs"
      });
    }

    // The operation and its procedure's steps commit together: a failed copy
    // leaves no operation behind.
    const created = await ctx.transaction(async (tx) => {
      const committed = await commitMethodRows(tx, {
        type: "job",
        on: { method: jobMakeMethodId },
        changes: [
          {
            op: "create",
            entity: "operation",
            ref: "operation",
            ...(id ? { id } : {}),
            fields: service.methodRowFields(fields, [], { create: !id })
          }
        ],
        message: `Add operation ${fields.description ?? ""}`.trim()
      });
      if (isServiceError(committed)) return committed;
      const operationId = committed.created.operation?.id ?? id!;
      if (!fields.procedureId) return { operationId };
      const procedure = await invokePosting(
        tx,
        "get-method",
        {
          type: "procedureToOperation",
          sourceId: fields.procedureId,
          targetId: operationId
        },
        service.getMethod
      );
      if (procedure.error) {
        return new InternalError({
          message: "Failed to get procedure",
          cause: procedure.error
        });
      }
      return { operationId };
    });
    if (created.isErr()) return created.error;
    const { operationId } = created.value;

    const recalculated = await service.recalculateMaterialMethod(ctx, {
      jobId,
      jobMakeMethodId,
      dependencies: true
    });
    if (recalculated) return recalculated;
    return { id: operationId };
  }
});

/**
 * Update an operation of a job's method.
 *
 * @remarks
 * Writes the operation's process, type, times, rates, work center, outside
 * processing costs and links; a field left out keeps its value. It never
 * moves to another job or method. Nothing is recalculated.
 *
 * @mcp
 */
export const updateJobOperation = defineServiceFn({
  input: jobOperationInput,
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, operation) {
    const job = await service.requireJob(ctx, operation.jobId);
    if (isServiceError(job)) return job;
    const {
      id,
      jobId: _jobId,
      jobMakeMethodId,
      ...fields
    } = normalizeOperationSourceIds(operation);
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { method: jobMakeMethodId },
      changes: [
        {
          op: "update",
          entity: "operation",
          id,
          fields: service.methodRowFields(fields, [])
        }
      ],
      message: `Update operation ${fields.description ?? ""}`.trim()
    });
    if (isServiceError(committed)) return committed;
    return { id };
  }
});

/**
 * Set one quantity of a job operation.
 *
 * @remarks
 * The planned `operationQuantity` is a change to the job's method and makes a
 * method revision. The completed, scrapped and reworked counts are what the
 * floor recorded, set as a correction.
 *
 * @mcp
 */
export const setJobOperationQuantity = defineServiceFn({
  input: z.object({
    id: z.string().min(1).describe("See production_getJobOperationsList."),
    column: z.enum([
      "operationQuantity",
      "quantityComplete",
      "quantityScrapped",
      "quantityReworked"
    ]),
    value: z.number().min(0)
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, column, value }) {
    if (column === "operationQuantity") {
      const committed = await commitMethodRows(ctx, {
        type: "job",
        on: { entity: "operation", id },
        changes: [
          { op: "update", entity: "operation", id, fields: { [column]: value } }
        ],
        message: "Set operation quantity"
      });
      if (isServiceError(committed)) return committed;
      return { id };
    }
    const count: Partial<Record<typeof column, number>> = { [column]: value };
    // execution-state write
    const updated = await ctx.asCaller.supabase
      .from("jobOperation")
      .update({ ...count, updatedBy: ctx.auditUserId })
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .select("id")
      .maybeSingle();
    if (updated.error) {
      return new InternalError({
        message: "Failed to update the operation",
        cause: updated.error
      });
    }
    if (!updated.data)
      return new NotFoundError({ message: "Job operation not found" });
    return { id };
  }
});

/**
 * Set the work instruction of a job operation.
 *
 * @remarks
 * Replaces the operation's work instruction; the rest of the operation is
 * unchanged. Refused while the job is locked (completed or cancelled), as
 * the job's editor is.
 *
 * @param id - The job operation's id.
 * @param text - The work instruction as Markdown: headings, **bold**,
 *   _italic_, lists, links, quotes and code, or the editor's document.
 *   `@[RW-010]` links the part with that number, as typing `@` in the
 *   editor does; `@[ST-050.B]` names a revision. An unknown number, or a
 *   bare number with several revisions, is refused. Empty text clears it.
 *
 * @mcp
 */
export const setJobOperationWorkInstruction = defineServiceFn({
  input: z.object({ id: z.string().min(1), text: workInstructionInput }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, text }) {
    const workInstruction =
      typeof text === "string"
        ? await withPartLinks(ctx, workInstructionFromText(text))
        : text;
    if (isServiceError(workInstruction)) return workInstruction;
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "operation", id },
      changes: [
        {
          op: "update",
          entity: "operation",
          id,
          fields: { workInstruction }
        }
      ],
      message: "Set work instruction"
    });
    if (isServiceError(committed)) return committed;
    return { id };
  }
});

/**
 * Remove an operation from a job's method.
 *
 * @remarks
 * Refused when production events are recorded against the operation. Then
 * the job's operation dependencies are recalculated.
 *
 * @mcp destructive
 */
export const deleteJobOperation = defineServiceFn({
  input: z.object({ jobId: z.string(), id: z.string() }),
  permission: Permissions.Production.Jobs.Full,

  async run(ctx, { jobId, id }) {
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("jobMakeMethodId")
      .eq("id", id)
      .eq("jobId", jobId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: operation.error.message,
        cause: operation.error
      });
    }
    if (!operation.data)
      return new NotFoundError({ message: "Operation not found" });
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "operation", id },
      changes: [{ op: "delete", entity: "operation", id }],
      message: "Delete operation"
    });
    if (isServiceError(committed)) return committed;
    const recalculated = await service.recalculateJob(ctx, jobId, {
      requirements: false
    });
    if (recalculated) return recalculated;
    return { id };
  }
});

/**
 * Remove several operations from a job's methods.
 *
 * @remarks
 * The bill of process's Delete Selected: `deleteJobOperation` for many rows.
 * Refused when any of them has recorded production events; the job's
 * operation dependencies are recalculated once.
 */
export const deleteJobOperations = defineServiceFn({
  input: z.object({ jobId: z.string(), ids: z.array(z.string()).min(1) }),
  permission: Permissions.Production.Jobs.Full,

  async run(ctx, { jobId, ids }) {
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const operations = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("id, jobMakeMethodId")
      .in("id", ids)
      .eq("jobId", jobId)
      .eq("companyId", ctx.company.id);
    if (operations.error) {
      return new InternalError({
        message: operations.error.message,
        cause: operations.error
      });
    }
    const committed = await service.commitJobMethodLevels(
      ctx,
      operations.data,
      (id) => ({ op: "delete", entity: "operation", id }),
      "Delete operations"
    );
    if (committed) return committed;
    const recalculated = await service.recalculateJob(ctx, jobId, {
      requirements: false
    });
    if (recalculated) return recalculated;
    return { ids };
  }
});

/**
 * Set the order of a job's operations.
 *
 * @remarks
 * `orders` maps an operation id to its new order. All or nothing: an id that
 * is not one of the job's operations refuses the whole reorder. Then the
 * job's operation dependencies are recalculated.
 *
 * @param orders - The new order of each operation, as a map of operation id to
 * order.
 *
 * @mcp
 */
export const reorderJobOperations = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    orders: z.record(z.string(), z.number())
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { jobId, orders }) {
    const job = await service.requireJob(ctx, jobId);
    if (isServiceError(job)) return job;
    const ids = Object.keys(orders);
    const operations = await ctx.asSystem.supabase
      .from("jobOperation")
      .select("id, jobMakeMethodId")
      .in("id", ids)
      .eq("jobId", jobId)
      .eq("companyId", ctx.company.id);
    if (operations.error) {
      return new InternalError({
        message: "Failed to update sort order",
        cause: operations.error
      });
    }
    if (operations.data.length !== ids.length) {
      return new InternalError({
        message: `Failed to update sort order: ${ids.length - operations.data.length} of ${ids.length} rows are not on this document`
      });
    }
    const committed = await service.commitJobMethodLevels(
      ctx,
      operations.data,
      (id) => ({
        op: "update",
        entity: "operation",
        id,
        fields: { order: orders[id] }
      }),
      "Reorder operations"
    );
    if (committed) return committed;
    const recalculated = await service.recalculateJob(ctx, jobId, {
      requirements: false
    });
    if (recalculated) {
      return new InternalError({
        message: "Failed to recalculate dependencies",
        cause: recalculated.cause
      });
    }
    return { jobId };
  }
});

/**
 * Set a job operation's status; marking it Done can complete the job.
 *
 * @remarks
 * Refused as the shop floor refuses it: In Progress on a Paused job, In
 * Progress or Done while a direct predecessor is unfinished under step order
 * Block (In Progress is allowed once time is on the operation), and Done while
 * required tracked parts are not scanned. Setting the status it already has
 * succeeds without a write. Marking it Done may complete the job (a database
 * trigger), so the picked material the operation (or the job) did not consume
 * is then returned to the warehouse; a failure there leaves the status changed
 * and is returned as `warning`.
 *
 * @mcp
 */
export const setJobOperationStatus = defineServiceFn({
  input: z.object({ id: z.string(), status: z.enum(jobOperationStatuses) }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, status }) {
    const companyId = ctx.company.id;
    if (status === "Done") {
      // As the MES Mark as Done does: the required parts must be scanned.
      const scans = await getRequiredScanShortfall(ctx.asSystem.supabase, {
        companyId,
        jobOperationId: id,
        parentIsSerial: false,
        quantity: 0
      });
      if (scans.message) {
        return scans.error
          ? new InternalError({ message: scans.message, cause: scans.error })
          : new RuleError({ message: scans.message });
      }
    }

    const updatedResult = await Result.tryPromise({
      try: () =>
        setOperationStatus(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          id,
          status
        }),
      catch: (error) => error
    });
    if (updatedResult.isErr()) {
      return new InternalError({
        message: "Failed to update status",
        cause: updatedResult.error
      });
    }
    const updated = updatedResult.value;
    if (!updated.ok) {
      return updated.reason === "notFound"
        ? new NotFoundError({ message: updated.message })
        : new RuleError({ message: updated.message });
    }

    if (status === "Done") {
      const sweep = await service.returnPickedRemaindersForOperation(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        {
          jobOperationId: id,
          userId: ctx.auditUserId,
          companyId: ctx.company.id
        }
      );
      if (sweep.error) {
        logger.error("Returning picked material failed after an operation", {
          companyId: ctx.company.id,
          jobOperationId: id,
          error: sweep.error
        });
        return {
          id,
          warning: "Operation updated, but returning picked material failed"
        };
      }
    }
    return { id, warning: null };
  }
});

/**
 * Report a produced quantity on a job operation and finish it when it reaches its target.
 *
 * @remarks
 * In order: the good quantity is recorded (refused on a locked job), the
 * operation's materials are backflushed (`issue`), and when good plus
 * reworked quantity reaches the operation's target it is set Done, which
 * completes the job when it was the last operation. Then its ended production
 * events are posted to the GL and the picked material it did not consume is
 * returned; a failure there is returned as `warning`. A failed backflush
 * leaves the quantity recorded. Refused, before anything is recorded, when
 * the company requires tracked materials issued and the operation's serial or
 * batch materials are short (code `ScansRequired`). Recorded against the
 * operator: the signed-in caller, or the `employeeId` an API key names (an
 * untracked item without one is recorded against the key's creator).
 *
 * A serial or batch tracked item is completed as the MES station completes
 * it, and an API key must name its operator (code `OperatorRequired`
 * without it). A batch records `quantity` on the operation's lot, a serial
 * item one unit at a time (`quantity` 1). First it checks the unit (code
 * `UnitRequired` when none is named, `UnitNotOpen` when the unit is not open
 * here; list them with `production_getOperationOpenUnits`) and the
 * operator's ability (`AbilityRequired`). The unit's label prints at the work
 * center's printer at the first or last operation, as at the station.
 *
 * @param trackedEntityId - The serial unit, or the batch (lot), being completed. Required for a tracked item.
 * @param notes - A note on the completion, kept with the quantity.
 * @param setupProductionEventId - The running Setup timer the quantity was made under, from production_startOperationTimer. A tracked item only.
 * @param laborProductionEventId - The running Labor timer the quantity was made under. A tracked item only.
 * @param machineProductionEventId - The running Machine timer the quantity was made under. A tracked item only.
 * @param employeeId - The operator who made the quantity, by user id. Required with an API key for a tracked item; a signed-in operator leaves it out.
 * @returns `done`, whether the operation is finished, and `trackedEntityId`, the unit or lot completed.
 *
 * @mcp
 */
export const completeOperation = defineServiceFn({
  input: z.object({
    operationId: z.string(),
    quantity: z.number().positive(),
    trackedEntityId: z.string().min(1).optional(),
    notes: z.string().optional(),
    setupProductionEventId: z.string().min(1).optional(),
    laborProductionEventId: z.string().min(1).optional(),
    machineProductionEventId: z.string().min(1).optional(),
    ...floorOperatorInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { operationId, quantity, notes, employeeId, ...linked }) {
    const companyId = ctx.company.id;
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select(
        "jobId, status, quantityComplete, quantityReworked, targetQuantity, operationQuantity, jobMakeMethod(requiresSerialTracking, requiresBatchTracking)"
      )
      .eq("id", operationId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: "Failed to read the operation",
        cause: operation.error
      });
    }
    if (!operation.data)
      return new NotFoundError({ message: "Operation not found" });
    const method = operation.data.jobMakeMethod;
    if (method?.requiresSerialTracking || method?.requiresBatchTracking) {
      return service.completeTrackedOperation(
        await service.floorContext(ctx, employeeId),
        {
          operation: {
            id: operationId,
            jobId: operation.data.jobId,
            status: operation.data.status
          },
          trackingType: method.requiresSerialTracking ? "Serial" : "Batch",
          quantity,
          notes,
          ...linked
        }
      );
    }
    const { trackedEntityId: _unit, ...events } = linked;
    if (Object.values(events).some(Boolean)) {
      return new ValidationError({
        message:
          "Production events are linked to a tracked item's completion only"
      });
    }
    // A refused operator throws out of the pair: the scan read only reads.
    const [floor, scans] = await Promise.all([
      service.floorContext(ctx, employeeId, { required: false }),
      getRequiredScanShortfall(ctx.asSystem.supabase, {
        companyId,
        jobOperationId: operationId,
        parentIsSerial: false,
        quantity
      })
    ]);
    if (scans.message) {
      return service.scanShortfallError(scans.message, scans.error);
    }

    // Strict backflush: refuse before the quantity is recorded.
    const check = await invokePosting(
      floor,
      "issue",
      { type: "jobOperationDryRun", id: operationId, quantity },
      issueMaterial
    );
    if (check.error) {
      return check.error;
    }

    const recorded = await createProductionQuantity(floor, {
      jobOperationId: operationId,
      type: "Production",
      quantity,
      notes
    });
    if (recorded.isErr()) return recorded.error;

    const issued = await invokePosting(
      floor,
      "issue",
      { type: "jobOperation", id: operationId, quantity },
      issueMaterial
    );
    if (issued.error) {
      return new InternalError({
        message: `The quantity is recorded, but its materials were not issued: ${issued.error.message}`,
        cause: issued.error
      });
    }

    // Scrap is left out, as the database's own completion check leaves it.
    const accounted =
      Number(operation.data.quantityComplete ?? 0) +
      Number(operation.data.quantityReworked ?? 0) +
      quantity;
    const target = Number(
      operation.data.targetQuantity ?? operation.data.operationQuantity ?? 0
    );
    if (accounted < target) {
      return { operationId, done: false, warning: null, trackedEntityId: null };
    }

    const finished = await service.finishCompletedOperation(floor, {
      id: operationId,
      jobId: operation.data.jobId,
      status: operation.data.status
    });
    return {
      operationId,
      done: true,
      warning: finished.warning,
      trackedEntityId: null
    };
  }
});

const { issuable } = jobStatusMachine.sets;
/** "Planned, Ready, In Progress or Paused". */
const ISSUABLE_JOB_STATUSES = `${issuable.slice(0, -1).join(", ")} or ${issuable.at(-1)}`;

/**
 * Issue an item to a job.
 *
 * @remarks
 * Takes `quantity` of the item from stock at the job's location and issues it
 * to the job's line for that item, as an operator's issue does. The job must
 * be Planned, Ready, In Progress or Paused. Make to Order lines are never
 * issued to; a job with more than one line of the item needs
 * `jobOperationId`. Refused for a serial-tracked item (its units are scanned
 * at the station), for more than the line still needs, for an untracked item
 * when the location holds less than `quantity`, and for a batch item when its
 * unexpired, unallocated batches at the location hold less. A batch item takes
 * its batches in the item's pick order. Returns the job and a one-line summary
 * of what was issued.
 *
 * @param jobId - The job to issue to.
 * @param itemId - The item to issue.
 * @param quantity - How much to issue, in the line's unit of measure.
 * @param jobOperationId - The operation whose line takes the item; needed when the job has more than one line of it.
 *
 * @mcp
 */
export const issueItemToJob = defineServiceFn({
  input: z.object({
    jobId: z.string().min(1),
    itemId: z.string().min(1),
    quantity: z.number().positive(),
    jobOperationId: z.string().min(1).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { jobId, itemId, quantity, jobOperationId }) {
    const companyId = ctx.company.id;
    const db = ctx.asSystem.pg;

    const facts = await service.getJobMaterialIssue(db, {
      companyId,
      jobId,
      itemId
    });
    if (!facts) {
      return new NotFoundError({ message: "Job or item not found" });
    }
    const { job, item } = facts;
    const jobName = job.jobId ?? job.id;
    const itemName = item.readableIdWithRevision ?? item.id;

    if (!jobStatusMachine.is("issuable", job.status)) {
      return new RuleError({
        message: `${jobName} is ${job.status}. Only ${ISSUABLE_JOB_STATUSES} jobs take material.`
      });
    }
    const lines = jobOperationId
      ? facts.lines.filter((line) => line.jobOperationId === jobOperationId)
      : facts.lines;
    if (lines.length === 0) {
      return new RuleError({
        message: jobOperationId
          ? `${jobName} has no line for ${itemName} on that operation.`
          : `${jobName} has no line for ${itemName}.`
      });
    }
    if (lines.length > 1) {
      return new RuleError({
        message: jobOperationId
          ? `${jobName} has more than one line for ${itemName} on that operation.`
          : `${jobName} has more than one line for ${itemName}. Name the operation.`
      });
    }
    const line = lines[0]!;
    if (!line.jobOperationId) {
      return new RuleError({
        message: `The line for ${itemName} on ${jobName} has no operation to issue to.`
      });
    }
    if (item.itemTrackingType === "Serial") {
      return new RuleError({
        message: `${itemName} is serial tracked. Scan its units at the station.`
      });
    }
    if (!job.locationId) {
      return new RuleError({ message: `${jobName} has no location.` });
    }
    // The posting checks again under the line's lock; this names the shortfall first.
    const stillNeeded = round(
      Number(line.estimatedQuantity ?? line.quantity ?? 0) -
        Number(line.quantityIssued ?? 0)
    );
    if (round(quantity) - stillNeeded > EPSILON) {
      return new RuleError({
        message:
          stillNeeded > EPSILON
            ? `${jobName} needs only ${stillNeeded} more ${itemName}.`
            : `${jobName} already has all its ${itemName}.`
      });
    }

    const stripes = await loadDemandStripes(db, companyId, job.projectId);
    const unit = line.unitOfMeasureCode ? ` ${line.unitOfMeasureCode}` : "";
    let posting: Parameters<typeof issueMaterial>[1];
    let batches = "";

    if (item.itemTrackingType !== "Batch") {
      posting = {
        type: "partToOperation",
        id: line.jobOperationId,
        materialId: line.id,
        itemId,
        quantity,
        adjustmentType: "Negative Adjmt.",
        refuseOverIssue: true,
        // A non-inventory item holds no stock to check.
        refuseShort: item.itemTrackingType === "Inventory"
      };
    } else {
      const pool = await readPickOrderPool(db, {
        companyId,
        itemId,
        locationId: job.locationId,
        projectIds: stripes,
        today: datetime
          .today(await getCompanyTimeZone(db, companyId))
          .toString()
      });
      const fill = greedyFillAllocation(pool.lots, quantity);
      const filled = round(fill.reduce((sum, lot) => sum + lot.quantity, 0));
      if (round(quantity) - filled > EPSILON) {
        return new RuleError({
          message: `Only ${filled}${unit} of ${itemName} is in batches ${jobName} can take.`
        });
      }

      const parentTrackedEntityId = await service.resolveIssueOutput(ctx, {
        jobOperationId: line.jobOperationId,
        jobMakeMethodId: line.jobMakeMethodId,
        jobName
      });
      if (parentTrackedEntityId instanceof RuleError)
        return parentTrackedEntityId;

      posting = {
        type: "trackedEntitiesToOperation",
        materialId: line.id,
        jobOperationId: line.jobOperationId,
        itemId,
        parentTrackedEntityId,
        children: fill.map((lot) => ({
          trackedEntityId: lot.trackedEntityId,
          quantity: lot.quantity
        })),
        refuseOvershoot: true
      };
      batches = ` (${fill.map((lot) => lot.readableId ?? lot.trackedEntityId).join(", ")})`;
    }

    const posted = await invokePosting(ctx, "issue", posting, issueMaterial);
    if (posted.error) {
      return posted.error.status < 500
        ? posted.error
        : new InternalError({
            message: "Failed to issue the material",
            cause: posted.error
          });
    }
    return {
      id: job.id,
      summary: `Issued ${round(quantity)}${unit} of ${itemName}${batches} to ${jobName}.`
    };
  }
});

const refillInputs = {
  stockTransferId: z.string().min(1),
  jobId: z.string().min(1),
  itemId: z.string().min(1),
  jobOperationId: z.string().min(1).optional()
};
const rateField = z.string().trim().min(1);
const refillPermission = Permissions.all(
  Permissions.Production.Jobs.Edit,
  Permissions.Inventory.StockTransfers.View
);

/**
 * Consume the previous batch after a refill.
 *
 * @remarks
 * On a completed stock transfer to the job material's bin, issue the previous
 * batch's full remainder to the job. The first fill and unrelated transfers
 * issue nothing. An optional numeric job field saves usage per day.
 *
 * @param stockTransferId - The completed transfer that refilled the bin.
 * @param jobId - The job using the batch.
 * @param itemId - The batch-tracked material.
 * @param jobOperationId - The operation when the item has several lines.
 * @param rateField - ID of the active numeric Job custom field for the daily rate.
 * @mcp
 */
export const consumePreviousBatch = defineServiceFn({
  input: z.object({ ...refillInputs, rateField: rateField.optional() }),
  permission: refillPermission,
  async run(ctx, input) {
    const result = await ctx.transaction((tx) =>
      service.applyBatchRefill(tx, input, true)
    );
    return result.isErr() ? result.error : result.value;
  }
});

/**
 * Recalculate a job's consumption rate after a refill.
 *
 * @remarks
 * Saves the previous load less its pre-refill balance, divided by elapsed days,
 * in the named numeric Job custom field. Leaves stock unchanged.
 *
 * @param stockTransferId - The completed transfer that refilled the bin.
 * @param jobId - The job using the batch.
 * @param itemId - The batch-tracked material.
 * @param jobOperationId - The operation when the item has several lines.
 * @param rateField - ID of the active numeric Job custom field for the daily rate.
 * @mcp
 */
export const recalculateConsumptionRate = defineServiceFn({
  input: z.object({ ...refillInputs, rateField }),
  permission: refillPermission,
  async run(ctx, input) {
    const result = await ctx.transaction((tx) =>
      service.applyBatchRefill(tx, input, false)
    );
    return result.isErr() ? result.error : result.value;
  }
});

/**
 * List the units of a tracked job operation that can still be completed.
 *
 * @remarks
 * A serial item lists its units not yet complete at this operation, in the
 * order they are made; `onHold` marks a unit an open quality issue holds,
 * which can't be worked until the issue is closed. A batch item lists the
 * job's open lot. An untracked item lists none. Pass a unit's `id` as
 * `trackedEntityId` to `production_completeOperation`.
 *
 * @returns `trackingType` (`Serial`, `Batch` or null) and `units`, each with `id`, `readableId`, `status` and `onHold`.
 *
 * @mcp
 */
export const getOperationOpenUnits = defineServiceFn({
  input: z.object({ operationId: z.string().min(1) }),
  permission: Permissions.Production.Jobs.View,

  async run(ctx, { operationId }) {
    const companyId = ctx.company.id;
    // As the MES reads them: units are inventory rows a production user may
    // not view. Every read is scoped to the caller's company.
    const client = ctx.asSystem.supabase;
    const facts = await readOperationUnitFacts(client, {
      companyId,
      operationIds: [operationId]
    });
    if (!facts) {
      return new InternalError({ message: "Failed to read the operation" });
    }
    const fact = facts.get(operationId);
    if (!fact) return new NotFoundError({ message: "Operation not found" });

    const trackingType = fact.serial
      ? ("Serial" as const)
      : fact.batch
        ? ("Batch" as const)
        : null;
    if (!trackingType || !fact.jobMakeMethodId) {
      return { trackingType, units: [] };
    }

    const units = await getTrackedEntitiesForOperation(client, {
      jobId: fact.jobId,
      operationId,
      jobMakeMethodId: fact.jobMakeMethodId,
      includeSerialOutputs: fact.serial,
      companyId
    });
    if (units.error) {
      return new InternalError({
        message: "Failed to read the operation's units",
        cause: units.error
      });
    }
    const open = units.data.filter((unit) =>
      fact.serial
        ? isSerialEntityIncompleteForOperation(unit, operationId)
        : unit.status !== "Consumed" && unit.status !== "Scrapped"
    );
    const holds = fact.serial
      ? await readUnitHolds(client, {
          companyId,
          unitIds: open.map((unit) => unit.id)
        })
      : { data: {}, error: null };
    if (holds.error) {
      return new InternalError({
        message: "Failed to read the units on hold",
        cause: holds.error
      });
    }

    return {
      trackingType,
      units: open.map((unit) => ({
        id: unit.id,
        readableId: unit.readableId,
        status: unit.status,
        onHold: (holds.data[unit.id]?.length ?? 0) > 0
      }))
    };
  }
});

/**
 * Issue an untracked material to a job operation, as the MES station does.
 *
 * @remarks
 * Recorded against the operator: the signed-in caller, or the `employeeId`
 * an API key names (code `OperatorRequired` without it). Runs the
 * station's checks: the operator's ability (code `AbilityRequired`) and the
 * work center's rules (code `RuleBlocked`: the message says which; a warning
 * passes when sent again with `acknowledged`, a block never does). The
 * posting then moves the stock, and refuses with its own reason (not enough
 * stock, a locked job). For a serial or batch material, use
 * `production_issueTrackedJobMaterial`.
 *
 * @param materialId - The job material the issue fills. Without it, an unplanned material is added to the operation.
 * @param adjustmentType - `Negative Adjmt.` issues to the job, `Positive Adjmt.` returns to stock, `Set Quantity` sets the issued quantity.
 * @param acknowledged - Send true after showing the operator a work center rule's warning.
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @returns `jobOperationId`.
 *
 * @mcp
 */
export const issueJobMaterial = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    itemId: z.string().min(1),
    materialId: z.string().min(1).optional(),
    quantity: z.number().positive(),
    adjustmentType: z.enum([
      "Negative Adjmt.",
      "Positive Adjmt.",
      "Set Quantity"
    ]),
    acknowledged: z.boolean().optional(),
    ...floorOperatorInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { employeeId, ...input }) {
    const floor = await service.floorContext(ctx, employeeId);
    const caller = { companyId: floor.company.id, userId: floor.auditUserId };
    const deps = service.floorWriteDeps(floor);
    const issued = await materialIssue.issueUntrackedMaterial(
      {
        serviceRole: deps.serviceRole,
        post: deps.post,
        ruleBlock: (args) =>
          workCenterMaterialBlock({
            client: deps.serviceRole,
            ...caller,
            ...args
          })
      },
      caller,
      input
    );
    if (!issued.ok) return service.floorError(issued);
    return { jobOperationId: input.jobOperationId };
  }
});

/**
 * Issue serial or batch tracked material into a unit at a job operation, as
 * the MES station does.
 *
 * @remarks
 * Recorded against the operator: the signed-in caller, or the `employeeId`
 * an API key names (code `OperatorRequired` without it). The material goes into `parentTrackedEntityId`:
 * the serial unit being built (code `UnitRequired` when none is named,
 * `UnitNotOpen` when it is not open here; list them with
 * `production_getOperationOpenUnits`), or the batch's lot. Refused for the
 * operator's ability (code `AbilityRequired`), and with code `OverIssue` when
 * the material's requirement is already issued: show the operator, then send
 * again with `allowOverIssue`. `production_getSuggestedIssueLots` names the
 * lots to send as `children`.
 *
 * @param children - The lots or serials taken, each with the quantity taken from it.
 * @param overrideExpired - Issue an expired lot where the company's policy allows it with a reason (`overrideReason`).
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @returns `jobOperationId`, `splitEntities` (the lots split by a part issue) and `warning`.
 *
 * @mcp
 */
export const issueTrackedJobMaterial = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    materialId: z.string().min(1),
    itemId: z.string().min(1).optional(),
    parentTrackedEntityId: z.string().min(1).optional(),
    children: z
      .array(
        z.object({
          trackedEntityId: z.string().min(1),
          quantity: z.number().positive()
        })
      )
      .min(1),
    allowOverIssue: z.boolean().optional(),
    overrideExpired: z.boolean().optional(),
    overrideReason: z.string().optional(),
    ...floorOperatorInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { employeeId, ...input }) {
    const floor = await service.floorContext(ctx, employeeId);
    const issued = await materialIssue.issueTrackedMaterial(
      service.floorWriteDeps(floor),
      { companyId: floor.company.id, userId: floor.auditUserId },
      input
    );
    if (!issued.ok) return service.floorError(issued);
    return {
      jobOperationId: input.jobOperationId,
      splitEntities: issued.splitEntities,
      warning: issued.warning ?? null
    };
  }
});

/**
 * Get the parts recorded into a job's serial unit, to correct them.
 *
 * @remarks
 * The unit's tracked materials (`lines`) and every Consume and Unconsume
 * recorded on them (`events`), newest first. Only an event that is
 * `correctable` can be sent to `production_reassignTrackedPart`.
 *
 * @param trackedEntityId - The serial unit, by tracked entity id.
 *
 * @mcp
 */
export const getUnitTraceability = defineServiceFn({
  input: getUnitTraceabilityInput,
  permission: Permissions.Production.TraceabilityCorrections.View,

  async run(ctx, input) {
    return run(ctx, "get-unit-traceability", () =>
      readUnitTraceability(ctx, input)
    );
  }
});

/**
 * Link a tracked part into a job's serial unit after the fact.
 *
 * @remarks
 * For a part that is in the unit but was never scanned. Works on a unit that
 * is complete or received and on a Closed job, never on a Cancelled one or a
 * scrapped unit. The part leaves stock as an issue takes it, so a quality
 * hold, an expired lot or stock at another location refuses it. Its cost goes
 * to WIP, or on a Closed job to production variance. The reason is kept on
 * the lineage record and in the job's audit log. Returns the part's tracked
 * entity id, a new one when only some of a lot is linked. To retry safely,
 * send the same `idempotencyKey`: the first link is returned.
 *
 * @param trackedEntityId - The serial unit, by tracked entity id.
 * @param materialId - The job material the part fills, a line of the unit's own make method.
 * @param part - The part's lot or serial number, or its tracked entity id.
 * @param reason - Why the history is corrected.
 * @param idempotencyKey - Unique per link into the unit, up to 200 characters.
 *
 * @mcp
 */
export const linkPartToUnit = defineServiceFn({
  input: linkPartToUnitInput,
  permission: Permissions.Production.TraceabilityCorrections.Edit,

  async run(ctx, input) {
    const linked = await run(ctx, "link-part-to-unit", () =>
      postPartLink(ctx, input)
    );
    if (linked instanceof Error) return linked;
    const { replayed, ...link } = linked;
    if (replayed) return link;
    await service.auditTraceabilityCorrection(ctx, {
      jobId: link.jobId,
      materialId: input.materialId,
      diff: {
        linkedPart: { old: null, new: link.trackedEntityId },
        unit: { old: null, new: input.trackedEntityId },
        quantity: { old: null, new: input.quantity },
        reason: { old: null, new: input.reason }
      }
    });
    return link;
  }
});

/**
 * Move a recorded part to another material line of the same job.
 *
 * @remarks
 * For a Consume or Unconsume that names the wrong line, or one deleted since.
 * Both lines must be for the same item, and neither or both Make to Order.
 * The record itself stays: two more take it back and book it on `materialId`,
 * and both lines' issued quantities follow. Stock and cost do not change.
 * Refused when a line would end below 0 issued, when the record is already
 * corrected, and when the part was scrapped out of the unit.
 *
 * @param trackedActivityId - The record, from `production_getUnitTraceability`.
 * @param trackedEntityId - The part on that record, by tracked entity id.
 * @param materialId - The job material it belongs to.
 * @param reason - Why the history is corrected.
 *
 * @mcp
 */
export const reassignTrackedPart = defineServiceFn({
  input: reassignTrackedPartInput,
  permission: Permissions.Production.TraceabilityCorrections.Edit,

  async run(ctx, input) {
    const moved = await run(ctx, "reassign-tracked-part", () =>
      postPartReassignment(ctx, input)
    );
    if (moved instanceof Error) return moved;
    await service.auditTraceabilityCorrection(ctx, {
      jobId: moved.jobId,
      materialId: input.materialId,
      diff: {
        jobMaterialId: { old: moved.fromMaterialId, new: input.materialId },
        part: { old: null, new: input.trackedEntityId },
        unit: { old: null, new: moved.unitId },
        reason: { old: null, new: input.reason }
      }
    });
    return moved;
  }
});

/**
 * Suggest the lots to issue a serial or batch tracked material from.
 *
 * @remarks
 * The lots the MES Issue dialog suggests: Available stock at the job's own
 * location and in its stock stripes (its project's stock first), in the
 * item's pick order (FEFO or FIFO), never an expired or already allocated
 * lot, filled up to `quantity`. Send them as `children` to
 * `production_issueTrackedJobMaterial`. Empty when nothing is in stock there.
 *
 * @returns Each lot's `trackedEntityId`, `readableId`, `quantity` to take and where it is.
 *
 * @mcp
 */
export const getSuggestedIssueLots = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    itemId: z.string().min(1),
    quantity: z.number().positive()
  }),
  permission: Permissions.Production.Jobs.View,

  async run(ctx, input) {
    const companyId = ctx.company.id;
    // The operation must be the company's before its job's stock is read.
    const operation = await ctx.asSystem.supabase
      .from("jobOperation")
      .select("id")
      .eq("id", input.jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: "Failed to read the operation",
        cause: operation.error
      });
    }
    if (!operation.data) {
      return new NotFoundError({ message: "Operation not found" });
    }
    const suggested = await issueLots.suggestIssueLots(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      { companyId, ...input }
    );
    return suggested.ok ? suggested.lots : service.floorError(suggested);
  }
});

/**
 * Pin a job operation's need-by date, or clear the pin.
 *
 * @remarks
 * A date marks the operation manually scheduled: the scheduler takes it as
 * the operation's need-by and never overwrites it; null hands it back to the
 * scheduler. Then the schedule is regenerated, so the pin propagates to the
 * operations upstream.
 *
 * @mcp
 */
export const setJobOperationDueDate = defineServiceFn({
  input: z.object({ id: z.string(), dueDate: z.string().nullable() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { id, dueDate }) {
    const update = await ctx.asCaller.supabase
      // execution-state write
      .from("jobOperation")
      .update({
        dueDate,
        manuallyScheduled: dueDate !== null,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .select("id")
      .maybeSingle();
    if (update.error) {
      return new InternalError({
        message: "Failed to update due date",
        cause: update.error
      });
    }
    if (!update.data)
      return new NotFoundError({ message: "Operation not found" });
    await service.notifyScheduleInputsChanged(
      ctx.company.id,
      "reorder",
      "Operation due date pinned"
    );
    return { id };
  }
});

/**
 * Copy a procedure's steps and parameters onto a job operation.
 *
 * @mcp
 */
export const syncJobOperationProcedure = defineServiceFn({
  input: z.object({ operationId: z.string(), procedureId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { operationId, procedureId }) {
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("jobId")
      .eq("id", operationId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: "Failed to read the operation",
        cause: operation.error
      });
    }
    if (!operation.data)
      return new NotFoundError({ message: "Operation not found" });
    const job = await service.requireJob(ctx, operation.data.jobId);
    if (isServiceError(job)) return job;

    const sync = await invokePosting(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        userId: ctx.auditUserId
      },
      "get-method",
      {
        type: "procedureToOperation",
        sourceId: procedureId,
        targetId: operationId
      },
      service.getMethod
    );
    if (sync.error) {
      return new InternalError({
        message: "Failed to sync procedure",
        cause: sync.error
      });
    }
    return { operationId };
  }
});

/**
 * Move a batch card on the operations board: its place in the dispatch order.
 *
 * @remarks
 * A batch card sits at its earliest member's priority, so every open member
 * takes `priority`. Only the dispatch order changes; nothing is rescheduled.
 * A Completing or Completed batch is read-only ("Batch unavailable").
 *
 * @mcp
 */
export const reprioritizeBatch = defineServiceFn({
  input: z.object({
    batchId: z.string().min(1),
    priority: z.number().refine(Number.isFinite, "Priority must be finite")
  }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { batchId, priority }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const batch = await client
      .from("jobOperationBatch")
      .select("status")
      .eq("id", batchId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (
      batch.error ||
      batch.data === null ||
      batch.data.status === "Completing" ||
      batch.data.status === "Completed"
    ) {
      return new RuleError({
        message: "Batch unavailable",
        cause: batch.error
      });
    }

    // Production → Jobs owns the operations; this page's permission is the
    // gate. Written as the system, for this company's batch only.
    const { data, error } = await ctx.asSystem.supabase
      // execution-state write
      .from("jobOperation")
      .update({
        priority,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("jobOperationBatchId", batchId)
      .eq("companyId", companyId)
      .not("status", "in", "(Done,Canceled)")
      .select("id");
    if (error)
      return new InternalError({ message: error.message, cause: error });
    if (data.length === 0)
      return new RuleError({ message: "Batch unavailable" });
    return { batchId };
  }
});

/**
 * Merge a completed batch's output lots of one item into one lot.
 *
 * @remarks
 * The ERP catch-up for a batch whose completion prompt was skipped. Only a
 * Completed batch qualifies. Its members' Available output lots of `itemId`
 * are read here, never taken from the caller; fewer than two is refused. The
 * merged lot's genealogy keeps every source job (`issue`
 * `mergeTrackedEntities`).
 *
 * @mcp
 */
export const mergeBatchOutputs = defineServiceFn({
  input: z.object({ batchId: z.string().min(1), itemId: z.string() }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { batchId, itemId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const batch = await client
      .from("jobOperationBatch")
      .select("status")
      .eq("id", batchId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (batch.error || batch.data?.status !== "Completed") {
      return new RuleError({
        message: "Only a completed batch's output lots can be merged",
        cause: batch.error
      });
    }

    const outputs = await service.getBatchOutputLots(
      client,
      batchId,
      companyId
    );
    if (outputs.error) {
      return new InternalError({
        message: "Failed to load the output lots",
        cause: outputs.error
      });
    }
    const lots = (outputs.data ?? []).filter((lot) => lot.itemId === itemId);
    if (lots.length < 2)
      return new RuleError({ message: "No mergeable output lots" });

    const merge = await mergeTrackedEntities(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        trackedEntityIds: lots.map((lot) => lot.id),
        companyId,
        userId: ctx.auditUserId
      }
    );
    if (merge.error) {
      return new InternalError({
        message: getErrorMessage(merge.error, "Failed to merge lots"),
        cause: merge.error
      });
    }
    return { readableId: merge.data?.readableId ?? null };
  }
});

/**
 * Create an operation batch, optionally released at once.
 *
 * @remarks
 * Groups open operations of one batchable process at `locationId` into a
 * Planned batch (`batch-operations` `create`: eligibility, the process's
 * material rules and the planned output lots are checked there). With
 * `release`, the operations' Draft / Planned jobs are then released through
 * the job page's checks (`purchaseOrdersBySupplierId` is the release dialog's
 * choice), the batch is put on the floor and the scheduler is told. When the
 * jobs' checks refuse, nothing is released and the batch is taken apart
 * again; any other failure leaves it Planned, to release or dissolve.
 *
 * @mcp
 */
export const createBatch = defineServiceFn({
  input: z.object({
    locationId: z.string().min(1),
    workCenterId: z.string().optional(),
    notes: z.string().optional(),
    release: z.boolean().default(false),
    jobOperationIds: z.array(z.string().min(1)).min(1),
    mergeOutput: z.boolean().default(false),
    outputLotNumber: z.string().optional(),
    lotNumbers: z
      .array(
        z.object({
          jobOperationId: z.string().min(1),
          lotNumber: z.string().trim().min(1)
        })
      )
      .optional(),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string()).optional()
  }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { purchaseOrdersBySupplierId, release, ...batch }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const result = await service.createJobOperationBatch(
      client,
      ctx.asSystem.pg,
      { ...batch, companyId, userId }
    );
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to create batch"),
        cause: result.error
      });
    }
    const created = result.data as { id?: string; readableId?: string } | null;
    const batchId = created?.id ?? null;

    if (release && batchId) {
      const ops = await client
        .from("jobOperation")
        .select("jobId")
        .in("id", batch.jobOperationIds)
        .eq("companyId", companyId);
      if (ops.error) {
        return new InternalError({
          message: "Failed to load the operations",
          cause: ops.error
        });
      }
      const jobs = await releaseBatchMemberJobs(ctx, {
        jobIds: ops.data.map((op) => op.jobId),
        purchaseOrdersBySupplierId
      });
      if (jobs.isErr()) {
        // The checks refuse before any job is released.
        if (jobs.error.category === "rule") {
          const dissolved = await service.updateJobOperationBatch(
            client,
            ctx.asSystem.pg,
            { type: "dissolve", batchId, companyId, userId }
          );
          if (dissolved.error) {
            logger.error("Failed to dissolve a batch whose release failed", {
              companyId,
              batchId,
              error: dissolved.error
            });
          }
        }
        return jobs.error;
      }
      if (jobs.value.failure) return jobs.value.failure;

      const flipped = await service.releaseJobOperationBatch(
        client,
        ctx.asSystem.pg,
        { batchId, companyId, userId }
      );
      if (flipped.error) {
        return new RuleError({
          message: getErrorMessage(
            flipped.error,
            "Failed to release the batch"
          ),
          cause: flipped.error
        });
      }
      await service.notifyScheduleInputsChanged(
        companyId,
        "work-center",
        "batch released at creation",
        batch.workCenterId
      );
    }
    return { batchId, readableId: created?.readableId ?? null };
  }
});

/**
 * Take a released batch back off the floor.
 *
 * @remarks
 * Allowed only before its first production event (`batch-operations`
 * `unrelease`); the batch goes back to Planned. Then the scheduler is told.
 *
 * @mcp
 */
export const unreleaseBatch = defineServiceFn({
  input: z.object({ batchId: z.string().min(1) }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { batchId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const batch = await client
      .from("jobOperationBatch")
      .select("workCenterId")
      .eq("id", batchId)
      .eq("companyId", companyId)
      .maybeSingle();
    const unreleased = await service.unreleaseJobOperationBatch(
      client,
      ctx.asSystem.pg,
      { batchId, companyId, userId: ctx.auditUserId }
    );
    if (unreleased.error) {
      return new RuleError({
        message: getErrorMessage(unreleased.error, "Failed to unrelease batch"),
        cause: unreleased.error
      });
    }

    // After the status flip is persisted: the wave must see the new state.
    await service.notifyScheduleInputsChanged(
      companyId,
      "work-center",
      "batch unreleased",
      batch.data?.workCenterId ?? undefined
    );
    return { batchId };
  }
});

/**
 * Change a batch's members or work center, or dissolve it.
 *
 * @remarks
 * `add` and `remove` take `jobOperationIds`; `update` sets the work center
 * (none clears it); `dissolve` deletes a batch that has not started. The
 * `batch-operations` server function checks each (eligibility, the material
 * rules, the batch's status) and its refusal is returned as a `rule` error.
 * Release and unrelease are their own operations.
 *
 * @mcp
 */
export const updateBatch = defineServiceFn({
  input: z.object({
    batchId: z.string().min(1),
    type: z.enum(["add", "remove", "update", "dissolve"]),
    jobOperationIds: z.array(z.string().min(1)).optional(),
    workCenterId: z.string().optional()
  }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { type, workCenterId, ...batch }) {
    const result = await service.updateJobOperationBatch(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        ...batch,
        type,
        // "update" clears the work center when none is sent.
        workCenterId: type === "update" ? (workCenterId ?? null) : workCenterId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      }
    );
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(result.error, `Failed to ${type} batch`),
        cause: result.error
      });
    }
    return { batchId: batch.batchId };
  }
});

/**
 * Dissolve operation batches.
 *
 * @remarks
 * Dissolves each Planned or Active batch on its own (`updateBatch`): a batch
 * that has recorded production is refused and listed in `failed` while the
 * rest still dissolve. A batch in any other status is skipped.
 */
export const dissolveBatches = defineServiceFn({
  input: z.object({ batchIds: z.array(z.string()).min(1) }),
  permission: Permissions.Production.Batches.Edit,

  async run(ctx, { batchIds }) {
    const ids = [...new Set(batchIds)];
    const batches = await fetchAllByIds(ids, (batch) =>
      ctx.asCaller.supabase
        .from("jobOperationBatch")
        .select("id, readableId, status")
        .in("id", batch)
        .eq("companyId", ctx.company.id)
        .order("id")
    );
    if (batches.error) {
      return new InternalError({
        message: "Failed to load the batches",
        cause: batches.error
      });
    }

    const dissolvable = batches.data.filter((batch) =>
      isBatchDissolvable(batch.status)
    );
    let dissolved = 0;
    const failed: { readableId: string; message: string }[] = [];
    for (const batch of dissolvable) {
      const result = await updateBatch(ctx, {
        batchId: batch.id,
        type: "dissolve"
      });
      if (result.isErr()) {
        failed.push({
          readableId: batch.readableId,
          message: result.error.message || "Failed to dissolve"
        });
      } else {
        dissolved += 1;
      }
    }
    return { dissolved, failed, skipped: ids.length - dissolvable.length };
  }
});

// --- People board ---------------------------------------------------------
/**
 * Put a person at a work center for a date.
 *
 * @remarks
 * Without `hours` the person works the whole shift there and their other
 * stations that day are replaced; with `hours` this station gets that part of
 * the day. The employee, location, work center and shift must be this
 * company's. Then the work center is rescheduled.
 *
 * @mcp
 */
export const assignPerson = defineServiceFn({
  input: peopleAssignmentValidator.omit({ id: true }),
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, assignment) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [assignment.employeeId],
      location: [assignment.locationId],
      shift: [assignment.shiftId],
      workCenter: [assignment.workCenterId]
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to assign people member",
      () =>
        service.upsertPeopleAssignment(ctx.asSystem.pg, {
          ...assignment,
          companyId: ctx.company.id,
          shiftId: assignment.shiftId || null,
          createdBy: ctx.auditUserId
        })
    );
    if (isServiceError(written)) return written;
    await service.notifyPeopleChange(ctx, "People assignment changed", [
      assignment.workCenterId
    ]);
    return { employeeId: assignment.employeeId };
  }
});

/**
 * Delete a person's assignment to a work center and reschedule that work center.
 *
 * @remarks
 * Returns the removed assignment in `removed`, which `restorePersonAssignments`
 * takes to undo it.
 *
 * @param id - The assignment to remove.
 *
 * @mcp destructive
 */
export const unassignPerson = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { id }) {
    const removed = await service.deletePeopleAssignment(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (removed.error) {
      return new InternalError({
        message: "Failed to remove people member",
        cause: removed.error
      });
    }
    await service.notifyPeopleChange(ctx, "People assignment removed", [
      removed.data.workCenterId
    ]);
    // what was removed, so the caller can offer to put it back
    return { id, removed: [removed.data] };
  }
});

/**
 * Put back assignments an unassign removed (its `removed` rows), as an undo.
 *
 * @remarks
 * All or nothing. The rows keep their ids, so repeating it changes nothing.
 * Refused when a day has been booked since. The work centers are rescheduled.
 *
 * @mcp
 */
export const restorePersonAssignments = defineServiceFn({
  input: peopleRestoreValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { rows }) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: rows.map((row) => row.employeeId),
      location: rows.map((row) => row.locationId),
      shift: rows.map((row) => row.shiftId),
      workCenter: rows.map((row) => row.workCenterId)
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to restore people assignments",
      () =>
        service.restorePeopleAssignments(
          ctx.asSystem.pg,
          ctx.company.id,
          ctx.auditUserId,
          rows
        )
    );
    if (isServiceError(written)) return written;
    if ("conflict" in written) {
      return new ConflictError({
        message:
          "Can't undo: that day has been booked since. Assign them again instead."
      });
    }
    await service.notifyPeopleChange(ctx, "People assignment restored", [
      ...new Set(rows.map((row) => row.workCenterId))
    ]);
    return { restored: written.restored };
  }
});

/**
 * Mark a person absent on a date.
 *
 * @remarks
 * The scheduler stops counting them that day; every work center they are
 * assigned at is rescheduled.
 *
 * @mcp
 */
export const markPersonAbsent = defineServiceFn({
  input: peopleAbsenceValidator.omit({ id: true }),
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, absence) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [absence.employeeId],
      shift: [absence.shiftId]
    });
    if (refused) return refused;

    const written = await service.setPeopleAbsence(ctx.asCaller.supabase, {
      ...absence,
      companyId: ctx.company.id,
      shiftId: absence.shiftId || null,
      createdBy: ctx.auditUserId
    });
    if (written.error) {
      return new InternalError({
        message: "Failed to mark absent",
        cause: written.error
      });
    }
    await service.notifyForEmployeeDate(
      ctx,
      absence.employeeId,
      absence.date,
      "People member marked absent"
    );
    return { id: written.data.id };
  }
});

/**
 * Clear a person's absence so the scheduler counts them again.
 *
 * @remarks
 * Every work center they are assigned at on `date` (the company's today when
 * not given) is rescheduled.
 *
 * @param id - The absence to clear.
 * @param date - The day whose assignments are rescheduled. Left out, the
 * company's today.
 *
 * @mcp destructive
 */
export const clearPersonAbsence = defineServiceFn({
  input: z.object({ id: z.string().min(1), date: z.string().optional() }),
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { id, date }) {
    const cleared = await service.clearPeopleAbsence(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (cleared.error) {
      return new InternalError({
        message: "Failed to clear absence",
        cause: cleared.error
      });
    }
    const day =
      date ||
      datetime
        .today(await getCompanyTimeZone(ctx.asCaller.supabase, ctx.company.id))
        .toString();
    await service.notifyForEmployeeDate(
      ctx,
      cleared.data.employeeId,
      day,
      "People absence cleared"
    );
    return { id };
  }
});

/**
 * Move a person's assignment to another work center.
 *
 * @remarks
 * A move onto a station the person already works that day merges the two.
 * Both the station they left and the one they joined are rescheduled.
 *
 * @mcp
 */
export const movePerson = defineServiceFn({
  input: peopleMoveValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { id, workCenterId }) {
    const refused = await service.requireBoardReferences(ctx, {
      workCenter: [workCenterId]
    });
    if (refused) return refused;

    const moved = await service.catchInternal(
      ctx,
      "Failed to move assignment",
      () =>
        service.movePeopleAssignment(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          workCenterId
        })
    );
    if (isServiceError(moved)) return moved;
    await service.notifyPeopleChange(ctx, "People assignment moved", [
      moved.workCenterId,
      moved.previousWorkCenterId
    ]);
    return { id };
  }
});

/**
 * Move a person's assignment to another person or another day at the same work center.
 *
 * @remarks
 * A move onto a day where that person already works the same work center
 * merges the two (hours add); onto a day where they work another work center,
 * their day is split across both. Refused when the person is absent that day.
 * The work center is rescheduled.
 *
 * @mcp
 */
export const movePersonCell = defineServiceFn({
  input: peopleMoveCellValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { id, employeeId, date }) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [employeeId]
    });
    if (refused) return refused;

    const moved = await service.catchInternal(
      ctx,
      "Failed to move assignment",
      () =>
        service.movePeopleAssignmentCell(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          employeeId,
          date
        })
    );
    if (isServiceError(moved)) return moved;
    if ("refused" in moved) {
      return new RuleError({ message: "This person is absent that day." });
    }
    await service.notifyPeopleChange(ctx, "People assignment moved", [
      moved.workCenterId
    ]);
    return { id: moved.id };
  }
});

/**
 * Set a person's whole day: their stations, hours at each, note and overtime.
 *
 * @remarks
 * The given rows become the day's assignments in one transaction (updated,
 * inserted or deleted to match). Every station they are at afterwards is
 * rescheduled.
 *
 * @mcp
 */
export const setPersonDay = defineServiceFn({
  input: peopleDayValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, day) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [day.employeeId],
      location: [day.locationId],
      shift: [day.shiftId],
      workCenter: day.rows.map((row) => row.workCenterId)
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to save working hours",
      () =>
        service.setPeopleDay(ctx.asSystem.pg, ctx.auditUserId, {
          ...day,
          companyId: ctx.company.id,
          shiftId: day.shiftId || null,
          note: day.note || null
        })
    );
    if (isServiceError(written)) return written;
    await service.notifyForEmployeeDate(
      ctx,
      day.employeeId,
      day.date,
      "People day hours changed"
    );
    return { employeeId: day.employeeId };
  }
});

/**
 * Set the hours of one assignment; none means the whole shift.
 *
 * @remarks
 * Lowering them frees the rest of the day for another station. Then the work
 * center is rescheduled.
 *
 * @mcp
 */
export const setPersonHours = defineServiceFn({
  input: peopleHoursValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, { id, hours }) {
    const result = await service.setPeopleAssignmentHours(
      ctx.asCaller.supabase,
      ctx.company.id,
      { id, hours: hours ?? null, updatedBy: ctx.auditUserId }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to set hours",
        cause: result.error
      });
    }
    await service.notifyPeopleChange(ctx, "People assignment hours changed", [
      result.data.workCenterId
    ]);
    return { id };
  }
});

/**
 * Authorize overtime for the assignments at a location on a date or a range of dates.
 *
 * @remarks
 * Optionally only a department's work centers or one shift. One UPDATE, so it
 * applies to all or none. Every work center touched is rescheduled. Returns
 * how many assignments were updated (`updated`), and on how many person-days
 * (`personDays`: a person split across stations is one).
 *
 * @mcp
 */
export const setPeopleOvertime = defineServiceFn({
  input: peopleOvertimeBulkValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, overtime) {
    const refused = await service.requireBoardReferences(ctx, {
      department: [overtime.departmentId],
      location: [overtime.locationId],
      shift: [overtime.shiftId]
    });
    if (refused) return refused;

    const rows = await service.catchInternal(
      ctx,
      "Failed to set overtime",
      () =>
        service.setPeopleOvertimeBulk(ctx.asSystem.pg, {
          ...overtime,
          companyId: ctx.company.id,
          toDate: overtime.toDate || null,
          shiftId: overtime.shiftId || null,
          departmentId: overtime.departmentId || null,
          updatedBy: ctx.auditUserId
        })
    );
    if (isServiceError(rows)) return rows;
    await service.notifyPeopleChange(
      ctx,
      "People overtime changed",
      rows.map((row) => row.workCenterId)
    );
    return {
      updated: rows.length,
      personDays: new Set(rows.map((row) => `${row.employeeId}:${row.date}`))
        .size
    };
  }
});

/**
 * Copy one day's people board at a location to another date.
 *
 * @remarks
 * People already assigned on the target date, or absent there, are skipped;
 * overtime is not copied. Then the location is rescheduled.
 *
 * @mcp
 */
export const copyPeopleDay = defineServiceFn({
  input: copyPeopleBoardValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, copy) {
    const refused = await service.requireBoardReferences(ctx, {
      location: [copy.locationId],
      shift: [copy.shiftId]
    });
    if (refused) return refused;

    const result = await service.catchInternal(
      ctx,
      "Failed to copy people board",
      () =>
        service.copyPeopleBoard(ctx.asSystem.pg, {
          ...copy,
          companyId: ctx.company.id,
          shiftId: copy.shiftId || null,
          createdBy: ctx.auditUserId
        })
    );
    if (isServiceError(result)) return result;
    await service.notifyPeopleChange(
      ctx,
      "People board copied from previous day"
    );
    return result;
  }
});

/**
 * Put a person at a work center for a whole week.
 *
 * @remarks
 * One assignment per working day of their shift (Monday to Friday when it has
 * none) from `weekStart`, leaving a day they are off or already booked in that
 * shift as it is. Then the work center is rescheduled.
 *
 * @returns `assigned`, the days written, and `skipped`, the working days left
 * as they were.
 *
 * @mcp
 */
export const assignPersonWeek = defineServiceFn({
  input: peopleWeekAssignValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, week) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [week.employeeId],
      location: [week.locationId],
      shift: [week.shiftId],
      workCenter: [week.workCenterId]
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to assign week",
      () =>
        service.assignPeopleWeek(ctx.asSystem.pg, ctx.auditUserId, {
          ...week,
          companyId: ctx.company.id,
          shiftId: week.shiftId || null
        })
    );
    if (isServiceError(written)) return written;
    await service.notifyPeopleChange(ctx, "People week assignment", [
      week.workCenterId
    ]);
    return {
      employeeId: week.employeeId,
      assigned: written.assigned,
      skipped: written.skipped
    };
  }
});

/**
 * Remove a person from a work center for the week from `weekStart`.
 *
 * @remarks
 * Then the work center is rescheduled.
 *
 * @mcp destructive
 */
export const unassignPersonWeek = defineServiceFn({
  input: peopleWeekUnassignValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, week) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [week.employeeId],
      shift: [week.shiftId],
      workCenter: [week.workCenterId]
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to unassign week",
      () =>
        service.unassignPeopleWeek(ctx.asSystem.pg, {
          ...week,
          companyId: ctx.company.id,
          shiftId: week.shiftId || null
        })
    );
    if (isServiceError(written)) return written;
    await service.notifyPeopleChange(ctx, "People week unassignment", [
      week.workCenterId
    ]);
    return { employeeId: week.employeeId, removed: written };
  }
});

/**
 * Move a person's week from one work center to another.
 *
 * @remarks
 * Then the work center they joined is rescheduled.
 *
 * @mcp
 */
export const movePersonWeek = defineServiceFn({
  input: peopleWeekMoveValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, week) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [week.employeeId],
      shift: [week.shiftId],
      workCenter: [week.workCenterId, week.fromWorkCenterId]
    });
    if (refused) return refused;

    const written = await service.catchInternal(
      ctx,
      "Failed to move week",
      () =>
        service.movePeopleWeek(ctx.asSystem.pg, {
          ...week,
          companyId: ctx.company.id,
          shiftId: week.shiftId || null
        })
    );
    if (isServiceError(written)) return written;
    await service.notifyPeopleChange(ctx, "People week move", [
      week.workCenterId
    ]);
    return { employeeId: week.employeeId };
  }
});

/**
 * Copy a whole week's people board at a location to another week.
 *
 * @remarks
 * The same skip rules as a day copy, day by day. Then the location is
 * rescheduled.
 *
 * @mcp
 */
export const copyPeopleWeekBoard = defineServiceFn({
  input: copyPeopleWeekValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, copy) {
    const refused = await service.requireBoardReferences(ctx, {
      location: [copy.locationId],
      shift: [copy.shiftId]
    });
    if (refused) return refused;

    const result = await service.catchInternal(
      ctx,
      "Failed to copy people week",
      () =>
        service.copyPeopleWeek(ctx.asSystem.pg, {
          ...copy,
          companyId: ctx.company.id,
          shiftId: copy.shiftId || null,
          createdBy: ctx.auditUserId
        })
    );
    if (isServiceError(result)) return result;
    await service.notifyPeopleChange(
      ctx,
      "People week copied from previous week"
    );
    return result;
  }
});

/**
 * Mark a person absent for a range of dates (at most 62 days).
 *
 * @remarks
 * One absence per date; a date already marked is skipped. Then the scheduler
 * is told. Returns how many days were marked.
 *
 * @mcp
 */
export const markPersonAbsentRange = defineServiceFn({
  input: peopleAbsenceRangeValidator,
  permission: Permissions.Production.ResourcePlanning.Edit,

  async run(ctx, range) {
    const refused = await service.requireBoardReferences(ctx, {
      employee: [range.employeeId],
      shift: [range.shiftId]
    });
    if (refused) return refused;

    const result = await service.catchInternal(
      ctx,
      "Failed to set absence range",
      () =>
        service.setPeopleAbsenceRange(ctx.asSystem.pg, ctx.auditUserId, {
          ...range,
          companyId: ctx.company.id,
          shiftId: range.shiftId || null
        })
    );
    if (isServiceError(result)) return result;
    await service.notifyPeopleChange(ctx, "People absence range set");
    return result;
  }
});

// --- Production planning --------------------------------------------------

/**
 * Create planned jobs for planning's suggested Make orders.
 *
 * @remarks
 * `items` are the parts being ordered, each with its orders (quantity, start
 * and due date, the planning week). Only new jobs: an order naming an
 * existing job is refused, since an existing job is changed through
 * `updatePlannedJob` or Apply. The location and every item must
 * be this company's. Per item: one whose manufacturing is blocked, needs
 * configuration or is held by an unreleased change notice is skipped and
 * named in `errors`. An order with a date that is not a real `YYYY-MM-DD` day
 * is named in `errors`. An order that starts (its start date, else its due
 * date less the item's lead time) before the location's today is refused and
 * listed in `refusedOrders` (item, segment and its index in the item's
 * `orders`). The item's other orders are still made. Each
 * becomes a Planned job (ASAP or Soft Deadline) at the location with the
 * item's method; the Make suggestions the orders answer are settled by the
 * quantity ordered. A job whose method could not be copied is kept and named
 * in `warnings`. The jobs' supply is recorded per week (`supplyForecast`) and
 * their requirements are recalculated. An item with no orders is counted as already planned (it has
 * an open job) or as needing nothing. When not one item could be ordered the
 * call fails with the first errors.
 *
 * @mcp
 */
export const orderPlannedJobs = defineServiceFn({
  input: z.object({
    locationId: z.string(),
    items: z
      .array(
        z.object({
          id: z.string(),
          // The netting segment of the grid row ('' is common).
          planningSegmentId: z.string().default(""),
          orders: z.array(productionOrderValidator)
        })
      )
      .min(1, "No items were provided to create production orders")
  }),
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { locationId, items }) {
    return service.createPlannedJobs(ctx, {
      locationId,
      items,
      createdByMrp: false
    });
  }
});

const notEditableFromPlanning =
  "This job is no longer Draft or Planned. Change it on the job.";

/**
 * Change a planned job's quantity or due date from the planning drawer.
 *
 * @remarks
 * Only a Draft or Planned job at `locationId` (`isJobEditableFromPlanning`,
 * checked again in the UPDATE itself), so a job released to the floor is
 * never edited from planning; a quantity change restates the scrap. Then a
 * new quantity recalculates the job's requirements, a new date tells the
 * scheduler. A failure there leaves the edit saved and is returned as
 * `warning`.
 *
 * @mcp
 */
export const updatePlannedJob = defineServiceFn({
  input: z.object({
    locationId: z.string(),
    job: z.discriminatedUnion("field", [
      z.object({
        id: z.string().min(1),
        field: z.literal("quantity"),
        value: z.number().positive()
      }),
      z.object({
        id: z.string().min(1),
        field: z.literal("dueDate"),
        value: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
      })
    ])
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { locationId, job }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const target = await service.readPlanningJob(ctx, job.id, locationId);
    if (isServiceError(target)) return target;
    if (!isJobEditableFromPlanning(target.status)) {
      return new ConflictError({ message: notEditableFromPlanning });
    }

    const saved = await service.updatePlanningJob(ctx.asSystem.supabase, {
      id: target.id,
      companyId,
      updatedBy: userId,
      ...(job.field === "quantity"
        ? { quantity: job.value }
        : { dueDate: job.value })
    });
    if (saved.error) {
      return new InternalError({
        message: "Failed to update job",
        cause: saved.error
      });
    }
    // Released (or finished) after the status check above.
    if (!saved.updated)
      return new ConflictError({ message: notEditableFromPlanning });

    // Saved from here on: a failure below is a warning on a saved edit.
    if (job.field === "quantity") {
      const recalc = await service.recalculateJobRequirements(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { id: target.id, companyId, userId }
      );
      if (recalc.error) {
        logger.error("Failed to recalculate job requirements from planning", {
          companyId,
          jobId: target.id,
          error: recalc.error
        });
        return {
          id: target.id,
          warning:
            "The quantity is saved, but the job's materials and operations were not recalculated. Recalculate the job."
        };
      }
      return { id: target.id, warning: null };
    }

    const notified = await service.notifyScheduleInputsChanged(
      ctx.company.id,
      "reorder",
      "Planning changed a job's due date",
      target.id
    );
    return {
      id: target.id,
      warning: notified
        ? null
        : "The due date is saved, but the schedule was not refreshed. Reschedule the location."
    };
  }
});
/**
 * Plan a Draft job from the planning drawer.
 *
 * @remarks
 * Only this location's make-to-stock Draft jobs: a job a sales order owns is
 * that order's, not planning's. Then `planDraftJob`: the requirements
 * recalculation, Draft → Planned, and MRP, so the job counts as supply and
 * the Make suggestion shrinks by it. `warning` is set when MRP did not run.
 *
 * @mcp
 */
export const planJobFromPlanning = defineServiceFn({
  input: z.object({ locationId: z.string(), jobId: z.string().min(1) }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { locationId, jobId }) {
    const target = await service.readPlanningJob(ctx, jobId, locationId);
    if (isServiceError(target)) return target;
    if (target.salesOrderId || target.salesOrderLineId) {
      return new ConflictError({
        message: "This job is for a sales order. Plan it on the job."
      });
    }
    if (target.status !== "Draft") {
      return new ConflictError({
        message: "Only a Draft job can be planned."
      });
    }
    const planned = await planDraftJob(ctx, { jobId: target.id });
    if (planned.isErr()) return planned.error;
    return { id: target.id, warning: planned.value.warning };
  }
});

const planningActionIdsInput = z
  .array(z.string().min(1))
  .min(1)
  .transform((ids) => [...new Set(ids)]);

type PlanningActionRow = NonNullable<
  Awaited<ReturnType<typeof service.getPlanningActionsByIds>>["data"]
>[number];

const CHANGE_ACTION_TYPES = [
  "Expedite",
  "Defer",
  "Increase",
  "Decrease",
  "Cancel"
] as const;

/**
 * Apply MRP's suggestions: edit, defer or cancel jobs and planned orders, or create Draft stock transfers.
 *
 * @remarks
 * Every id is read from the persisted worklist (only an Open change action on
 * a job or a planned order; the type, job and suggested value come from the row, never the
 * caller); `type` keeps only actions of that type. A job that is not Draft or
 * Planned is never edited from planning: its action is listed in
 * `requiresManualAction`. Expedite / Defer move the jobs' due dates in one
 * transaction, then the scheduler is told once. Increase / Decrease set the
 * job's quantity (guarded on Draft / Planned in the UPDATE) and recalculate
 * it; Cancel runs `cancelJob` from Draft / Planned. Each of those
 * is claimed right before its change, three jobs at a time, and a failed one
 * gives its claim back. An action on a Make planned order edits that order
 * in one transaction: Expedite / Defer set its due date (the release date
 * moves by the same days), Increase / Decrease its quantity, and the order
 * becomes Firm; Cancel deletes it. When any such action applied, MRP runs
 * once the batch is written (`replanAfterChange`), as after a firm or an
 * edit. With no `type`, an Open Transfer or Borrow creates a
 * Draft project stock transfer (`applyTransferPlanningActions`, which needs
 * Edit on Projects). Returns what was `applied`, the `transfers` created,
 * what needs review, `warnings` (applied, with a follow-up step that failed)
 * and `errors`. Needs Edit on Material Planning; an action on a job also
 * needs Edit on Jobs, else it is listed in `errors`. Every read comes before
 * the first write, so once something is applied a later failure is listed in
 * `errors` and the answer still names what was applied.
 *
 * @param planningActionIds - The planning actions to apply. Only Open ones that
 * are on a job or a planned order, or Transfer and Borrow actions, are applied.
 * @param type - Apply only actions of this type: Expedite, Defer, Increase,
 * Decrease or Cancel. Left out, Transfer and Borrow actions are applied too:
 * each creates a Draft stock transfer.
 *
 * @mcp
 */
export const applyPlanningActions = defineServiceFn({
  input: z.object({
    planningActionIds: planningActionIdsInput,
    type: z.enum(CHANGE_ACTION_TYPES).optional()
  }),
  permission: utils.applyPlanningActionsPermission,

  run: (ctx, { planningActionIds, type }) =>
    service.replanAfterPlannedOrderChanges(
      ctx,
      async (changedPlannedOrderIds) => {
        const companyId = ctx.company.id;
        const userId = ctx.auditUserId;
        const client = ctx.asSystem.supabase;
        const db = ctx.asSystem.pg;
        const applied: string[] = [];
        const requiresManualAction: { id: string; jobId: string | null }[] = [];
        const errors: string[] = [];
        // Applied, but a follow-up step failed: reported, never rolled back.
        const warnings: string[] = [];

        // A claim that is not given back leaves the action Actioned with nothing
        // applied, so a failed release is reported, never swallowed.
        const releaseClaim = async (planningActionId: string) => {
          const released = await service.releasePlanningActionClaim(client, {
            id: planningActionId,
            companyId,
            userId
          });
          if (released.error) {
            logger.error("Failed to release a planning action claim", {
              companyId,
              planningActionId,
              error: released.error
            });
            errors.push(
              `Planning action ${planningActionId} could not be reopened: ${released.error}`
            );
          }
        };

        // Every read comes before the first write: once a write has
        // committed (a transfer, a planned order), a later failure is an
        // `errors` line in the answer, never an error that hides `applied`.
        const actionRows = await service.getPlanningActionsByIds(db, {
          ids: planningActionIds,
          companyId
        });
        if (actionRows.error) {
          return new InternalError({
            message: "Failed to read planning actions",
            cause: actionRows.error
          });
        }
        const rowById = new Map(actionRows.data.map((row) => [row.id, row]));

        // A Transfer or a Borrow creates a Draft project stock transfer
        // (approved and posted on the transfer pages); it is never one of the
        // change actions below. Only a plain Apply (no `type`) takes them.
        const transferIds = type
          ? []
          : planningActionIds.filter((id) => {
              const row = rowById.get(id);
              return (
                (row?.type === "Transfer" || row?.type === "Borrow") &&
                row.status === "Open"
              );
            });
        const transferIdSet = new Set(transferIds);

        // The gate is Material Planning; each action needs the page of what it
        // changes: a job Edit on Jobs, a Make planned order Material Planning.
        const canEditJobs = ctx.can(utils.applyPlanningJobActionsPermission);
        const canChangePlannedOrders = ctx.can(
          utils.plannedOrderChangePages.Make
        );
        const eligible: { planningActionId: string; row: PlanningActionRow }[] =
          [];
        const plannedOrderTargets: service.PlannedOrderPlanningAction[] = [];
        for (const planningActionId of planningActionIds) {
          if (transferIdSet.has(planningActionId)) continue;
          const row = rowById.get(planningActionId);
          if (!row) {
            errors.push(`Planning action ${planningActionId} not found`);
            continue;
          }
          if (row.status !== "Open") {
            errors.push(`Planning action ${planningActionId} is not open`);
            continue;
          }
          if (
            type
              ? row.type !== type
              : !(CHANGE_ACTION_TYPES as readonly string[]).includes(row.type)
          ) {
            errors.push(
              type
                ? `Planning action ${planningActionId} is a ${row.type}, not ${type}`
                : `Planning action ${planningActionId} is a ${row.type}, which Apply cannot batch`
            );
            continue;
          }
          if (row.plannedOrderId) {
            // A Make planned order: edited (and firmed) or deleted below.
            const target = service.plannedOrderTargetOf(row);
            if (!target) {
              errors.push(
                `Planning action ${planningActionId} is a ${row.type}, which Apply cannot batch`
              );
              continue;
            }
            if (!canChangePlannedOrders) {
              errors.push(
                `Planning action ${planningActionId} changes a planned order, which needs Edit on Production → Material Planning`
              );
              continue;
            }
            plannedOrderTargets.push(target);
            continue;
          }
          if (!row.jobId) {
            errors.push(
              `Planning action ${planningActionId} does not target a job`
            );
            continue;
          }
          if (!canEditJobs) {
            errors.push(
              `Planning action ${planningActionId} changes a job, which needs Edit on Jobs`
            );
            continue;
          }
          eligible.push({ planningActionId, row });
        }

        // One statement: the id list is a parameter, never a PostgREST URL.
        const jobIds = [...new Set(eligible.map(({ row }) => row.jobId!))];
        const jobs = await service.catchInternal(
          ctx,
          "Failed to read the planning actions' jobs",
          async () =>
            jobIds.length > 0
              ? db
                  .selectFrom("job")
                  .select(["id", "status", "quantityReceivedToInventory"])
                  .where("id", "in", jobIds)
                  .where("companyId", "=", companyId)
                  .execute()
              : []
        );
        if (isServiceError(jobs)) return jobs;
        const jobStatusById = new Map(jobs.map((job) => [job.id, job.status]));
        // MRP sizes a job on what it has still to make (`quantity` less
        // `quantityReceivedToInventory`); `job.quantity` is the total.
        const receivedByJobId = new Map(
          jobs.map((job) => [
            job.id,
            Number(job.quantityReceivedToInventory ?? 0)
          ])
        );

        const toClaim: typeof eligible = [];
        for (const target of eligible) {
          const jobId = target.row.jobId!;
          const status = jobStatusById.get(jobId);
          if (status === undefined) {
            errors.push(
              `Job for planning action ${target.planningActionId} not found`
            );
            continue;
          }
          if (!isJobEditableFromPlanning(status)) {
            // On the floor, finished, closed or cancelled since MRP ran.
            requiresManualAction.push({ id: target.planningActionId, jobId });
            continue;
          }
          toClaim.push(target);
        }

        // ── Writes ──
        const transferOutcome = await applyTransferPlanningActions({
          db: ctx.asSystem.pg,
          companyId,
          userId,
          planningActionIds: transferIds,
          canEditProjects: ctx.can(Permissions.Projects.Projects.Edit)
        });
        applied.push(...transferOutcome.applied);
        errors.push(...transferOutcome.errors);

        // Planned orders: one transaction for the whole batch. No scheduler
        // notice — a planned order is not a job the scheduler places. MRP
        // re-plans once the whole batch is written, as after a firm or an
        // edit (`replanAfterPlannedOrderChanges`).
        const plannedOutcome = await service.applyPlannedOrderTargets(db, {
          companyId,
          userId,
          orderType: "Make",
          targets: plannedOrderTargets
        });
        applied.push(...plannedOutcome.applied);
        errors.push(...plannedOutcome.errors);
        for (const id of plannedOutcome.changedPlannedOrderIds) {
          changedPlannedOrderIds.add(id);
        }

        // Dates: ONE transaction for every Expedite / Defer, then ONE scheduler
        // event (a "reorder" event re-stamps the whole company whatever its job).
        const dateActions = toClaim.filter(
          ({ row }) =>
            (row.type === "Expedite" || row.type === "Defer") &&
            row.suggestedDate
        );
        if (dateActions.length > 0) {
          const rescheduled = await Result.tryPromise({
            try: () =>
              service.applyProductionPlanningDateActions(db, {
                companyId,
                userId,
                actions: dateActions.map(({ planningActionId, row }) => ({
                  planningActionId,
                  jobId: row.jobId!,
                  suggestedDate: row.suggestedDate
                }))
              }),
            catch: (error) => error
          });
          if (rescheduled.isErr()) {
            // One transaction: none of the dates moved, the actions stay Open.
            logger.error("Failed to reschedule jobs from planning", {
              companyId,
              planningActionIds: dateActions.map((a) => a.planningActionId),
              error: rescheduled.error
            });
            errors.push(
              `Failed to reschedule jobs: ${getErrorMessage(rescheduled.error, "unknown error")}`
            );
          }
          const outcome = rescheduled.isOk() ? rescheduled.value : undefined;
          if (outcome) {
            applied.push(...outcome.applied);
            requiresManualAction.push(...outcome.refused);
            for (const id of outcome.alreadyApplied) {
              errors.push(`Planning action ${id} was already applied`);
            }
            if (outcome.applied.length > 0) {
              const notified = await service.notifyScheduleInputsChanged(
                ctx.company.id,
                "reorder",
                `Planning rescheduled ${outcome.applied.length} job(s)`
              );
              if (!notified) {
                warnings.push(
                  `${outcome.applied.length} due date(s) are saved, but the schedule was not refreshed`
                );
              }
            }
          }
        }

        // Each action is claimed right before its own change: a request that dies
        // here strands at most the actions in flight, which the next MRP run
        // re-emits as fresh Open actions. Resolves to the claimed suggestion.
        const claim = async (planningActionId: string) => {
          const claimed = await service.markPlanningActionsActioned(db, {
            ids: [planningActionId],
            companyId,
            userId
          });
          if (claimed.error) {
            logger.error("Failed to claim a planning action", {
              companyId,
              planningActionId,
              error: claimed.error
            });
            errors.push(
              `Planning action ${planningActionId} could not be claimed: ${claimed.error.message}`
            );
            return null;
          }
          const [row] = claimed.data;
          if (!row) {
            errors.push(
              `Planning action ${planningActionId} was already applied`
            );
            return null;
          }
          return {
            suggestedQuantity: service.planningActionQuantity(
              row.suggestedQuantity
            )
          };
        };

        // Two actions on one job (an Increase and a Cancel) must not run at once:
        // group by job, run the groups three at a time, each group in order.
        const byJob = groupBy(
          toClaim.filter(
            ({ row }) =>
              row.type === "Cancel" ||
              row.type === "Increase" ||
              row.type === "Decrease"
          ),
          ({ row }) => row.jobId!
        );
        await async.map(
          Object.values(byJob),
          async (group) => {
            for (const { planningActionId, row } of group) {
              const claimedRow = await claim(planningActionId);
              if (!claimedRow) continue;
              const jobId = row.jobId!;

              if (row.type === "Cancel") {
                const cancelled = await cancelJob(ctx, {
                  jobId,
                  // Read Draft / Planned above; released since, it goes to
                  // review instead of losing its picks.
                  fromStatuses: [...PLANNING_EDITABLE_JOB_STATUSES]
                });
                if (cancelled.isErr()) {
                  await releaseClaim(planningActionId);
                  if (cancelled.error.category === "conflict") {
                    requiresManualAction.push({ id: planningActionId, jobId });
                  } else {
                    errors.push(
                      `Failed to cancel job for planning action ${planningActionId}: ${cancelled.error.message}`
                    );
                  }
                  continue;
                }
                if (cancelled.value.warning)
                  warnings.push(cancelled.value.warning);
              } else {
                const update = await service.updatePlanningJob(client, {
                  id: jobId,
                  companyId,
                  updatedBy: userId,
                  quantity:
                    Number(
                      claimedRow.suggestedQuantity ?? row.suggestedQuantity
                    ) + (receivedByJobId.get(jobId) ?? 0)
                });
                if (update.error) {
                  await releaseClaim(planningActionId);
                  errors.push(
                    `Failed to update job quantity for planning action ${planningActionId}: ${update.error.message}`
                  );
                  continue;
                }
                if (!update.updated) {
                  // Released (or finished) since it was read.
                  await releaseClaim(planningActionId);
                  requiresManualAction.push({ id: planningActionId, jobId });
                  continue;
                }
                const recalc = await service.recalculateJobRequirements(
                  client,
                  db,
                  {
                    id: jobId,
                    companyId,
                    userId
                  }
                );
                if (recalc.error) {
                  // The quantity change stands, and the action stays Actioned.
                  logger.error(
                    "Failed to recalculate job requirements after a planning action",
                    { companyId, jobId, planningActionId, error: recalc.error }
                  );
                  warnings.push(
                    `Planning action ${planningActionId}: the quantity is saved, but the job's materials and operations were not recalculated`
                  );
                }
              }
              applied.push(planningActionId);
            }
          },
          { concurrency: 3 }
        );

        return {
          applied,
          // The Draft project stock transfers the applied Transfers and Borrows
          // created, for the toast's links.
          transfers: transferOutcome.transfers,
          requiresManualAction,
          warnings,
          errors
        };
      }
    )
});
/**
 * Firm a planned order.
 *
 * @remarks
 * A person holds a Firm planned order: MRP no longer changes its quantity or
 * dates, and raises a planning action when it disagrees. A Make planned order
 * needs Edit on production's Material Planning, a Buy planned order Edit on purchasing's. A
 * Firm order is left as it is; a Converted one is refused. MRP runs after
 * the change (`replanAfterChange`).
 */
export const firmPlannedOrder = defineServiceFn({
  input: plannedOrderIdValidator,
  // The planned order's type decides the page: the body checks it.
  permission: { anyOf: utils.plannedOrderChangeGate },
  async run(ctx, { id, locationId }) {
    const order = await service.readPlannedOrderForChange(ctx, id, locationId);
    if (isServiceError(order)) return order;
    const done = {
      id,
      status: "Firm" as const,
      message: "Planned order firmed"
    };
    if (order.status === "Firm") return done;
    const firmed = await service.catchInternal(
      ctx,
      "Failed to firm the planned order",
      () =>
        service.firmPlannedOrder(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        })
    );
    if (isServiceError(firmed)) return firmed;
    if (!firmed) {
      return new ConflictError({
        message: "The planned order changed since it was read"
      });
    }
    await service.replanAfterChange(ctx, `planned order ${id} firmed`);
    return done;
  }
});

/**
 * Give a Firm planned order back to MRP.
 *
 * @remarks
 * The order becomes Planned again, with no firm stamp, and the next MRP run
 * may change or delete it. A Make planned order needs Edit on production's
 * Material Planning, a Buy planned order Edit on purchasing's
 * (`plannedOrderChangePages`). A Planned order is left as it is; a Converted
 * one is refused. MRP runs after the change (`replanAfterChange`).
 */
export const unfirmPlannedOrder = defineServiceFn({
  input: plannedOrderIdValidator,
  // The planned order's type decides the page: the body checks it.
  permission: { anyOf: utils.plannedOrderChangeGate },
  async run(ctx, { id, locationId }) {
    const order = await service.readPlannedOrderForChange(ctx, id, locationId);
    if (isServiceError(order)) return order;
    const done = {
      id,
      status: "Planned" as const,
      message: "Planned order returned to MRP"
    };
    if (order.status === "Planned") return done;
    const unfirmed = await service.catchInternal(
      ctx,
      "Failed to unfirm the planned order",
      () =>
        service.unfirmPlannedOrder(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        })
    );
    if (isServiceError(unfirmed)) return unfirmed;
    if (!unfirmed) {
      return new ConflictError({
        message: "The planned order changed since it was read"
      });
    }
    await service.replanAfterChange(ctx, `planned order ${id} unfirmed`);
    return done;
  }
});

/**
 * Change a planned order's quantity or due date.
 *
 * @remarks
 * The edit firms the order, so MRP keeps the planner's numbers. A new due
 * date moves the release date by the same number of days, and must fall in
 * a planning week (else a validation error). A Make planned
 * order needs Edit on production's Material Planning, a Buy planned order Edit on purchasing's.
 * A Converted order is refused.
 */
export const updatePlannedOrder = defineServiceFn({
  input: updatePlannedOrderValidator,
  // The planned order's type decides the page: the body checks it.
  permission: { anyOf: utils.plannedOrderChangeGate },
  async run(ctx, { id, locationId, quantity, dueDate }) {
    if (quantity === undefined && dueDate === undefined) {
      return new ValidationError({
        message: "Change the quantity or the due date"
      });
    }
    const order = await service.readPlannedOrderForChange(ctx, id, locationId);
    if (isServiceError(order)) return order;
    const updated = await Result.tryPromise({
      try: () =>
        service.updatePlannedOrders(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          edits: [{ id, quantity, dueDate }]
        }),
      catch: (error) => error
    });
    if (updated.isErr()) {
      // a due date no planning week holds: the order would have no week
      if (updated.error instanceof service.PlannedOrderOutsideHorizonError) {
        return new ValidationError({ message: updated.error.message });
      }
      return new InternalError({
        message: "Failed to update the planned order",
        cause: updated.error
      });
    }
    const changed: string[] = updated.value;
    if (changed.length === 0) {
      return new ConflictError({
        message: "The planned order changed since it was read"
      });
    }
    await service.replanAfterChange(ctx, `planned order ${id} edited`);
    return { id, status: "Firm" as const, message: "Planned order updated" };
  }
});

/**
 * Dismiss Open Make-side planning suggestions, until their need changes materially.
 *
 * @remarks
 * Only Open Make-side actions change; a dismissed one stays dismissed until
 * its need changes materially. Returns how many changed.
 *
 * @mcp
 */
export const dismissProductionPlanningActions = defineServiceFn({
  input: z.object({ planningActionIds: planningActionIdsInput }),
  permission: Permissions.Production.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds }) {
    const result = await service.dismissPlanningActions(ctx.asSystem.pg, {
      ids: planningActionIds,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      kind: "Make"
    });
    return service.changedPlanningActions(
      ctx,
      result,
      planningActionIds.length,
      "dismiss"
    );
  }
});

/**
 * Return Dismissed Make-side planning suggestions to Open.
 *
 * @remarks
 * Only Dismissed Make-side actions change. Returns how many changed.
 *
 * @mcp
 */
export const reopenProductionPlanningActions = defineServiceFn({
  input: z.object({ planningActionIds: planningActionIdsInput }),
  permission: Permissions.Production.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds }) {
    const result = await service.reopenDismissedPlanningActions(
      ctx.asSystem.pg,
      {
        ids: planningActionIds,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        kind: "Make"
      }
    );
    return service.changedPlanningActions(
      ctx,
      result,
      planningActionIds.length,
      "reopen"
    );
  }
});

/**
 * Assign production planning suggestions to an employee, or unassign them.
 *
 * @remarks
 * The assignee must be an active employee of this company; none unassigns.
 * The assignment overrides the owner MRP would resolve on its next run. Only
 * Open and Dismissed Make-side actions change. Returns how many changed.
 *
 * @mcp
 */
export const assignProductionPlanningActions = defineServiceFn({
  input: z.object({
    planningActionIds: planningActionIdsInput,
    assignee: z.string().optional()
  }),
  permission: Permissions.Production.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds, assignee }) {
    if (
      assignee &&
      !(await isActiveCompanyEmployee(
        ctx.asSystem.supabase,
        ctx.company.id,
        assignee
      ))
    ) {
      return new ValidationError({
        message: "Choose an employee of this company"
      });
    }
    const result = await service.assignPlanningActions(ctx.asSystem.pg, {
      ids: planningActionIds,
      companyId: ctx.company.id,
      assignee: assignee || null,
      userId: ctx.auditUserId,
      kind: "Make"
    });
    return service.changedPlanningActions(
      ctx,
      result,
      planningActionIds.length,
      "assign"
    );
  }
});

// --- Production quantities and procedures ---------------------------------

/**
 * Record a production quantity (good, scrap or rework) on a job operation.
 *
 * @remarks
 * Refused when the operation's job is locked (Completed, Closed or
 * Cancelled), and a good or rework quantity is refused while a direct
 * predecessor is unfinished under step order Block, since reaching the target
 * sets the operation Done. A scrap reason is kept only on Scrap. When a scrap
 * approval rule applies to the scrap's estimated value, only an approver at
 * that tier may record it, and the approval is recorded with it. A
 * back-office entry: the work event says it came from the ERP, not the shop
 * floor.
 *
 * @mcp
 */
export const createProductionQuantity = defineServiceFn({
  input: productionQuantityValidator,
  permission: Permissions.Production.Jobs.Create,

  async run(ctx, { id: _id, ...quantity }) {
    const companyId = ctx.company.id;
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("job(status)")
      .eq("id", quantity.jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (operation.error) {
      return new InternalError({
        message: "Failed to read the operation",
        cause: operation.error
      });
    }
    if (!operation.data)
      return new NotFoundError({ message: "Operation not found" });
    if (isJobLocked(operation.data.job?.status)) {
      return new RuleError({ message: JOB_LOCKED_MESSAGE });
    }
    if (quantity.type !== "Scrap") {
      const outOfOrder = await quantityStepOrderRefusal(ctx.asSystem.pg, {
        companyId,
        jobOperationIds: [quantity.jobOperationId]
      });
      if (outOfOrder) return new RuleError({ message: outOfOrder });
    }

    const scrapReasonId =
      quantity.type === "Scrap" ? quantity.scrapReasonId : undefined;
    // A Scrap row can go in as the system, and the reason's foreign key
    // accepts another company's reason.
    const reasonRefusal = scrapReasonId
      ? await refuseUnlessOwned(ctx, "scrapReason", { id: scrapReasonId })
      : null;
    if (reasonRefusal) return reasonRefusal;
    // Read first: a failed read must not leave an approval behind.
    const writer =
      quantity.type === "Scrap"
        ? (await service.scrapQuantityWriter(ctx)).client
        : ctx.asCaller.supabase;
    // A scrap approval rule: only an approver at the scrap's tier records it.
    const approval =
      quantity.type === "Scrap"
        ? await service.approveErpScrap(ctx, {
            type: "operation",
            jobOperationId: quantity.jobOperationId,
            quantity: quantity.quantity,
            scrapReasonId,
            notes: quantity.notes
          })
        : { scrapRequestId: null };
    if (isServiceError(approval)) return approval;

    const insert = await service.upsertProductionQuantity(writer, {
      ...quantity,
      // The form names the employee who produced it; else the caller.
      createdBy: quantity.createdBy || ctx.auditUserId,
      scrapReasonId,
      companyId
    });
    await service.settleErpScrapApproval(
      ctx,
      approval.scrapRequestId,
      insert.error
        ? { error: { status: insert.status, code: insert.error.code } }
        : insert.data?.id
          ? "written"
          : { error: null }
    );
    if (insert.error || !insert.data?.id) {
      return new InternalError({
        message: "Failed to insert production quantity",
        cause: insert.error
      });
    }

    // The source is what makes the MES-vs-ERP ratio readable: a clerk typing
    // yesterday's paper traveller in is a different fact from an operator.
    const common = {
      companyId,
      userId: ctx.auditUserId,
      productionQuantityId: insert.data.id,
      jobOperationId: quantity.jobOperationId,
      quantity: quantity.quantity,
      source: "erp" as const
    };
    if (quantity.type === "Scrap") {
      trackWorkEvent("scrap_reported", {
        ...common,
        scrapReasonId: scrapReasonId ?? null
      });
    } else if (quantity.type === "Production") {
      trackWorkEvent("production_quantity_reported", common);
    }
    return { id: insert.data.id };
  }
});

/**
 * Correct a recorded production quantity.
 *
 * @remarks
 * Needs Edit on the job's quantities (Production → Jobs). A scrap reason is
 * kept only on Scrap. Scrap the correction adds meets the scrap approval rules,
 * as in `createProductionQuantity`.
 */
export const updateProductionQuantity = defineServiceFn({
  input: productionQuantityValidator.safeExtend({ id: z.string() }),
  permission: productionQuantityEditGate,

  async run(ctx, { id, ...quantity }) {
    const scrapReasonId =
      quantity.type === "Scrap" ? quantity.scrapReasonId : undefined;
    // Scrap added by a correction meets the scrap approval rules for the
    // added quantity: raised, turned into scrap, or moved to an operation.
    let approval: { scrapRequestId: string | null } = { scrapRequestId: null };
    let writer = {
      ruled: false,
      client: ctx.asCaller.supabase
    };
    // What the row held when the added scrap was valued.
    let expected:
      | { type: string; quantity: number; jobOperationId: string }
      | undefined;
    if (quantity.type === "Scrap") {
      // Nor does the reason's foreign key check its company.
      const reasonRefusal = scrapReasonId
        ? await refuseUnlessOwned(ctx, "scrapReason", { id: scrapReasonId })
        : null;
      if (reasonRefusal) return reasonRefusal;
      writer = await service.scrapQuantityWriter(ctx);
    }
    if (writer.ruled) {
      const current = await ctx.asCaller.supabase
        .from("productionQuantity")
        .select("type, quantity, jobOperationId")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalError({
          message: "Failed to read the production quantity",
          cause: current.error
        });
      }
      if (!current.data) {
        return new NotFoundError({
          message: "Production quantity not found"
        });
      }
      expected = {
        type: current.data.type,
        quantity: Number(current.data.quantity),
        jobOperationId: current.data.jobOperationId
      };
      // Scrap moved to another operation is new scrap there, at its value.
      const alreadyScrapped =
        current.data.type === "Scrap" &&
        current.data.jobOperationId === quantity.jobOperationId
          ? Number(current.data.quantity)
          : 0;
      const added = quantity.quantity - alreadyScrapped;
      if (added > 0) {
        const approved = await service.approveErpScrap(ctx, {
          type: "operation",
          jobOperationId: quantity.jobOperationId,
          quantity: added,
          scrapReasonId,
          notes: quantity.notes
        });
        if (isServiceError(approved)) return approved;
        approval = approved;
      }
    }

    const update = await service.upsertProductionQuantity(
      writer.client,
      {
        ...quantity,
        id,
        scrapReasonId,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      },
      expected
    );
    const changed = !update.error && !update.data;
    await service.settleErpScrapApproval(
      ctx,
      approval.scrapRequestId,
      update.error
        ? { error: { status: update.status, code: update.error.code } }
        : changed
          ? "refused"
          : "written"
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update production quantity",
        cause: update.error
      });
    }
    if (changed) {
      return new ConflictError({
        message:
          "This quantity changed while you were editing it. Reload it and save again."
      });
    }
    return { id };
  }
});

/**
 * Change procedures' name, content, status, process or tags.
 *
 * @remarks
 * A field left out is unchanged. One UPDATE for every procedure given.
 *
 * @mcp
 */
export const setProcedureFields = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    name: z.string().optional(),
    content: optionalTiptapDoc,
    status: z.enum(procedureStatus).optional(),
    processId: z.string().optional(),
    tags: z.array(z.string()).optional()
  }),
  permission: Permissions.Production.Procedures.Edit,

  async run(ctx, { ids, content: parsedContent, ...fields }) {
    let update = ctx.asCaller.supabase
      .from("procedure")
      .update({
        ...fields,
        ...(parsedContent !== undefined ? { content: parsedContent } : {}),
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    // Only a Draft procedure's content is editable, as in the editor.
    if (parsedContent !== undefined) update = update.eq("status", "Draft");
    const updated = await update.select("id");
    if (updated.error) {
      return new InternalError({
        message: "Failed to update procedure",
        cause: updated.error
      });
    }
    if (parsedContent !== undefined && updated.data.length !== ids.length) {
      return new RuleError({
        message: "Only a Draft procedure's content can change"
      });
    }
    return { ids };
  }
});

// --- Assembly instructions -------------------------------------------------
/**
 * Create an assembly instruction for an item from its 3D model.
 *
 * @remarks
 * The model is `modelUploadId` when it is this company's and usable, else
 * the item's own. Refused when there is no usable model, and when the model
 * still needs converting while the geometry service is down. Then the
 * instruction is created, and the model converted when it is not yet, or
 * motion planning started when it is converted and has no plan. `autogen`
 * says the page should generate the steps once the plan is ready.
 *
 * @mcp
 */
export const createAssemblyInstruction = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    modelUploadId: z.string().optional()
  }),
  permission: Permissions.Production.Assemblies.Create,

  async run(ctx, { itemId, modelUploadId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // An explicit model (e.g. from the part details page) wins when usable.
    let model: { id: string } | null = null;
    let modelState: AssemblyModelState = "none";
    if (modelUploadId) {
      const explicit = await client
        .from("modelUpload")
        .select("id, processingStatus, glbPath, graphPath, modelPath")
        .eq("id", modelUploadId)
        .eq("companyId", companyId)
        .maybeSingle();
      const explicitState = getAssemblyModelState(explicit.data ?? null);
      if (explicit.data && explicitState !== "none") {
        model = explicit.data;
        modelState = explicitState;
      }
    }

    const derived = await service.getModelForItem(client, itemId, companyId);
    if (!derived.item) {
      return new NotFoundError({
        message: "Failed to load the selected item"
      });
    }
    if (!model && derived.model && derived.modelState !== "none") {
      model = derived.model;
      modelState = derived.modelState;
    }
    if (!model) {
      return new RuleError({
        message:
          "The selected item has no 3D model. Upload a STEP file on the item's Model tab first."
      });
    }

    // A model that still needs converting can't become a usable instruction
    // while the geometry service is down: refuse rather than strand a record.
    const needsConversion =
      modelState === "convertible" || modelState === "failed";
    const assemblerHealthy = await service.isAssemblerServiceHealthy();
    if (needsConversion && !assemblerHealthy) {
      return service.geometryServiceDown(ctx, "model conversion");
    }

    const create = await service.upsertAssemblyInstruction(client, {
      name: derived.item.name || "Assembly",
      modelUploadId: model.id,
      itemId,
      companyId,
      createdBy: userId
    });
    if (create.error || !create.data?.id) {
      return new InternalError({
        message: "Failed to create assembly instruction",
        cause: create.error
      });
    }

    // Lazy conversion: only a model used in an assembly is converted.
    if (needsConversion) {
      await trigger("assembly-convert", {
        companyId,
        modelUploadId: model.id,
        userId
      });
    } else if (modelState === "converted" && assemblerHealthy) {
      // A model converted before this instruction existed may have no plan
      // yet: start it, so it is ready by the time the steps are generated.
      const planJob = await service.getLatestAssemblyPlanJob(client, model.id);
      const planStatus = planJob.data?.status;
      if (
        planStatus !== "Success" &&
        planStatus !== "Processing" &&
        planStatus !== "Queued"
      ) {
        await service.startAssemblyPlan(ctx, model.id);
      }
    }

    return { id: create.data.id, autogen: modelState !== "none" };
  }
});

/**
 * Re-run motion planning for an instruction's model.
 *
 * @remarks
 * The model must be converted, the geometry service up and no plan running.
 * A stale Queued or Processing plan row (its event lost, or its worker gone)
 * is failed first so it can't shadow the new run. With steps, the plan keeps
 * their order and re-plans the motions; `fresh` (Regenerate Steps) plans from
 * scratch, re-detecting grouping, and is refused while a step is manually
 * authored or Done. `mode` says which run started.
 *
 * @mcp
 */
export const replanAssembly = defineServiceFn({
  input: z.object({ id: z.string(), fresh: z.boolean().default(false) }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, fresh }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const instruction = await service.readInstructionModel(ctx, id);
    if (isServiceError(instruction)) return instruction;
    const { modelUploadId } = instruction;

    if (instruction.modelUpload?.processingStatus !== "Success") {
      return new RuleError({
        message: "The model must finish converting before planning"
      });
    }
    if (!(await service.isAssemblerServiceHealthy())) {
      return service.geometryServiceDown(ctx, "motion planning");
    }

    const planJob = await service.getLatestAssemblyPlanJob(
      client,
      modelUploadId
    );
    if (isAssemblyPlanRunning(planJob.data)) {
      return new ConflictError({
        message: "Motion planning is already running"
      });
    }
    if (
      planJob.data?.status === "Queued" ||
      planJob.data?.status === "Processing"
    ) {
      // Ruled non-live above: a Queued event never picked up, or a Processing
      // run whose worker is gone.
      await client
        .from("assemblyPlanJob")
        .update({
          status: "Failed",
          error:
            planJob.data.status === "Queued"
              ? "Planning never started — the job event was lost"
              : "Planning run was lost (worker restarted mid-run)",
          updatedAt: datetime.timestamp()
        })
        .eq("id", planJob.data.id)
        .eq("companyId", companyId);
    }

    const stepCount = await client
      .from("assemblyInstructionStep")
      .select("id", { count: "exact", head: true })
      .eq("assemblyInstructionId", id)
      .eq("companyId", companyId);
    const steps = stepCount.count ?? 0;

    // A regenerate replaces every step once the plan lands: refuse now,
    // rather than run the planner and only then fail.
    if (fresh && steps > 0) {
      const locked = await client
        .from("assemblyInstructionStep")
        .select("id", { count: "exact", head: true })
        .eq("assemblyInstructionId", id)
        .eq("companyId", companyId)
        .or("planConfidence.eq.manual,status.eq.Done");
      if ((locked.count ?? 0) > 0) {
        return new RuleError({
          message:
            "Some steps are manually authored or Done — reset or delete them before regenerating"
        });
      }
    }

    // `fresh` re-derives the auto-detected units too (the worker omits them
    // for this run); step generation swaps their rows once the plan lands.
    const keepsOrder = !fresh && steps > 0;
    await service.startAssemblyPlan(ctx, modelUploadId, {
      ...(keepsOrder ? { reMotionFor: id } : {}),
      ...(fresh ? { reDetectUnits: true } : {})
    });
    return {
      mode: keepsOrder ? "remotion" : fresh ? "fresh" : "plan"
    } as const;
  }
});

/**
 * Generate an instruction's steps from its model's motion plan.
 *
 * @remarks
 * `generate` needs an instruction with no steps; `regenerate` replaces them
 * and is refused while a step is manually authored or Done. With no plan yet
 * this starts one (planning is lazy) unless the model is still converting or a
 * plan is already running, and answers `planning: true`: the page polls and
 * submits again when the plan lands. Steps are seeded with the BOM items the
 * components map to; `unmappedComponentCount` is the components with none.
 *
 * @mcp destructive
 */
export const generateAssemblySteps = defineServiceFn({
  input: z.object({
    id: z.string(),
    mode: z.enum(["generate", "regenerate"]).default("generate")
  }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, mode }) {
    // The service role: the auto-detected units it materializes need create
    // and delete under RLS, which an update-authorized caller may lack. Every
    // read and write is scoped to the company.
    const result = await service.generateAssemblyStepsFromPlan(
      ctx.asSystem.supabase,
      {
        assemblyInstructionId: id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        mode
      }
    );
    if (result.ok) {
      return {
        planning: false,
        created: result.created,
        unmappedComponentCount: result.unmappedComponentCount ?? 0
      };
    }

    if (result.reason === "no-plan" && result.modelUploadId) {
      if (!(await service.isAssemblerServiceHealthy())) {
        return service.geometryServiceDown(ctx, "motion planning");
      }
      const [model, planJob] = await Promise.all([
        ctx.asSystem.supabase
          .from("modelUpload")
          .select("processingStatus")
          .eq("id", result.modelUploadId)
          .eq("companyId", ctx.company.id)
          .maybeSingle(),
        service.getLatestAssemblyPlanJob(
          ctx.asSystem.supabase,
          result.modelUploadId
        )
      ]);
      if (shouldStartAssemblyPlan(model.data?.processingStatus, planJob.data)) {
        await service.startAssemblyPlan(ctx, result.modelUploadId);
      }
      return { planning: true, created: 0, unmappedComponentCount: 0 };
    }

    return new RuleError({
      message:
        result.reason === "steps-exist"
          ? "Steps already exist — delete them before generating from the plan"
          : result.reason === "steps-locked"
            ? (result.message ?? "Some steps are locked — cannot regenerate")
            : result.reason === "no-model"
              ? "This instruction has no processed model"
              : (result.message ?? "Failed to generate steps")
    });
  }
});

/**
 * Cancel an instruction's running model conversion or motion plan.
 *
 * @remarks
 * Fails the Processing job rows of that `kind`, then tells the geometry
 * service to stop them (best effort: without it, a finishing job would bring
 * the run back). Cancelling a conversion fails the model's conversion too.
 * `cancelled` is how many jobs were running.
 *
 * @mcp destructive
 */
export const cancelAssemblyJob = defineServiceFn({
  input: z.object({ id: z.string(), kind: z.enum(["convert", "plan"]) }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, kind }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const instruction = await service.readInstructionModel(ctx, id);
    if (isServiceError(instruction)) return instruction;
    const { modelUploadId } = instruction;

    const cancelled = await client
      .from("assemblyPlanJob")
      .update({
        status: "Failed",
        error: "Cancelled by user",
        updatedAt: datetime.timestamp()
      })
      .eq("modelUploadId", modelUploadId)
      .eq("companyId", companyId)
      .eq("kind", kind)
      .eq("status", "Processing")
      .select("id");
    if (cancelled.error) {
      return new InternalError({
        message: "Could not cancel the job",
        cause: cancelled.error
      });
    }

    if (ASSEMBLER_SERVICE_URL && cancelled.data.length > 0) {
      await Promise.allSettled(
        cancelled.data.map((job) =>
          fetch(`${ASSEMBLER_SERVICE_URL}/v1/jobs/${job.id}/cancel`, {
            method: "POST",
            headers: ASSEMBLER_SERVICE_API_KEY
              ? { Authorization: `Bearer ${ASSEMBLER_SERVICE_API_KEY}` }
              : {},
            signal: AbortSignal.timeout(5000)
          })
        )
      );
    }

    if (kind === "convert") {
      // The item pages own the model: written as the system, this company's only.
      await ctx.asSystem.supabase
        .from("modelUpload")
        .update({
          processingStatus: "Failed",
          processingError: "Cancelled by user"
        })
        .eq("id", modelUploadId)
        .eq("companyId", companyId)
        .in("processingStatus", ["Queued", "Processing"]);
    }
    return { cancelled: cancelled.data.length };
  }
});

/**
 * Discard an instruction's converted model and plans, and convert the source file again.
 *
 * @mcp destructive
 */
export const reconvertAssemblyModel = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id }) {
    const instruction = await service.readInstructionModel(ctx, id);
    if (isServiceError(instruction)) return instruction;
    const invalidated = await service.invalidateAssemblyModelCache(
      ctx.asCaller.supabase,
      instruction.modelUploadId
    );
    if (invalidated.error) {
      return new InternalError({
        message: "Could not invalidate the model cache",
        cause: invalidated.error
      });
    }
    await trigger("assembly-convert", {
      companyId: ctx.company.id,
      modelUploadId: instruction.modelUploadId,
      userId: ctx.auditUserId
    });
    return { modelUploadId: instruction.modelUploadId };
  }
});

/**
 * Convert an instruction's model that is not converted yet, or whose last conversion failed.
 *
 * @remarks
 * Refused while a conversion is running, for a converted model, for a format
 * the geometry service cannot convert (only STEP), and while the service is
 * down.
 *
 * @mcp
 */
export const convertAssemblyModel = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id }) {
    const instruction = await service.readInstructionModel(ctx, id);
    if (isServiceError(instruction)) return instruction;
    if (!instruction.modelUpload) {
      return new NotFoundError({
        message: "Could not find the instruction's model"
      });
    }
    const modelState = getAssemblyModelState(instruction.modelUpload);
    if (modelState !== "convertible" && modelState !== "failed") {
      return new RuleError({
        message:
          modelState === "processing"
            ? "Model conversion is already in progress"
            : modelState === "converted"
              ? "The model is already converted"
              : "This model cannot be converted (only STEP files are supported)"
      });
    }
    if (!(await service.isAssemblerServiceHealthy())) {
      return service.geometryServiceDown(ctx, "model conversion");
    }
    await trigger("assembly-convert", {
      companyId: ctx.company.id,
      modelUploadId: instruction.modelUpload.id,
      userId: ctx.auditUserId
    });
    return { modelUploadId: instruction.modelUpload.id };
  }
});

/**
 * Match an instruction's model components to its item's bill of materials.
 *
 * @remarks
 * Strong name matches first, then unique quantity matches as low-confidence
 * fallbacks; existing mappings are kept. Then every step's materials are
 * backfilled from the full mapping set (additive: manual edits survive).
 * Returns how many components were mapped, the BOM lines left unmatched and
 * the step materials added.
 *
 * @mcp
 */
export const matchAssemblyBom = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id }) {
    const args = {
      assemblyInstructionId: id,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    };
    const result = await service.autoMatchAssemblyComponents(
      ctx.asCaller.supabase,
      args
    );
    if ("error" in result) return new RuleError({ message: result.error });
    const materials = await service.syncAssemblyStepMaterialsFromMappings(
      ctx.asCaller.supabase,
      args
    );
    return { ...result, materialsCreated: materials.created };
  }
});

/**
 * Map one model component (by geometry) to a BOM item.
 *
 * @remarks
 * A human-confirmed (high-confidence) mapping. The item flows onto every step
 * of the instruction that installs the component (additive).
 *
 * @mcp
 */
export const mapAssemblyComponent = defineServiceFn({
  input: z.object({
    id: z.string(),
    modelUploadId: z.string().min(1),
    geometryHash: z.string().min(1),
    itemId: z.string().min(1)
  }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, modelUploadId, geometryHash, itemId }) {
    const owned = await service.requireOwnRecords(ctx, [
      ["modelUpload", modelUploadId, "model"],
      ["item", itemId, "item"]
    ]);
    if (owned) return owned;
    const upsert = await service.upsertAssemblyComponentMapping(
      ctx.asCaller.supabase,
      {
        modelUploadId,
        geometryHash,
        itemId,
        confidence: "high",
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (upsert.error) {
      return new InternalError({
        message: "Failed to map part",
        cause: upsert.error
      });
    }
    await service.syncAssemblyStepMaterialsFromMappings(ctx.asCaller.supabase, {
      assemblyInstructionId: id,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      geometryHashes: [geometryHash]
    });
    return { geometryHash };
  }
});

/**
 * Move, copy or remove model components between an instruction's steps.
 *
 * @remarks
 * `move` takes them off every other step, `duplicate` adds them to the target
 * and keeps them where they are, `remove` takes them off every step. One
 * transaction. The target step then gets the BOM items those components map
 * to.
 *
 * @mcp destructive
 */
export const reassignAssemblyComponents = defineServiceFn({
  input: assemblyStepComponentsReassignValidator.safeExtend({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, targetStepId, componentNodeIds, mode }) {
    const moved = await service.catchInternal(
      ctx,
      "Failed to assign components",
      () =>
        service.reassignAssemblyStepComponents(ctx.asSystem.pg, {
          assemblyInstructionId: id,
          companyId: ctx.company.id,
          targetStepId,
          componentNodeIds,
          mode,
          updatedBy: ctx.auditUserId
        })
    );
    if (isServiceError(moved)) return moved;
    if (targetStepId) {
      await service.syncAssemblyStepMaterialsFromMappings(
        ctx.asCaller.supabase,
        {
          assemblyInstructionId: id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          stepIds: [targetStepId],
          onlyComponentNodeIds: componentNodeIds
        }
      );
    }
    return { id };
  }
});

/**
 * Set the model components a step installs.
 *
 * @remarks
 * The components added pull their mapped BOM items onto the step's materials
 * (additive: a removal or a manual material edit is left alone).
 *
 * @mcp
 */
export const setAssemblyStepComponents = defineServiceFn({
  input: z.object({
    id: z.string(),
    stepId: z.string(),
    componentNodeIds: z.array(z.string())
  }),
  permission: Permissions.Production.Assemblies.Edit,

  async run(ctx, { id, stepId, componentNodeIds }) {
    const client = ctx.asCaller.supabase;
    const previous = await client
      .from("assemblyInstructionStep")
      .select("componentNodeIds")
      .eq("id", stepId)
      .eq("assemblyInstructionId", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (previous.error) {
      return new InternalError({
        message: "Failed to read the step",
        cause: previous.error
      });
    }
    if (!previous.data) return new NotFoundError({ message: "Step not found" });

    const update = await service.updateAssemblyStepComponents(client, {
      id: stepId,
      componentNodeIds,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update components",
        cause: update.error
      });
    }

    const before = new Set(previous.data.componentNodeIds ?? []);
    const added = componentNodeIds.filter((nodeId) => !before.has(nodeId));
    if (added.length > 0) {
      await service.syncAssemblyStepMaterialsFromMappings(client, {
        assemblyInstructionId: id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        stepIds: [stepId],
        onlyComponentNodeIds: added
      });
    }
    return { stepId };
  }
});

/**
 * Copy an instruction's steps into a job operation.
 *
 * @remarks
 * Refused when the operation's job is locked. Steps are matched by the
 * instruction step they came from: updated, inserted, or deleted when gone;
 * the operation's own steps are untouched. Each synced step's BOM parts,
 * slides and tools are linked from the operation's materials and tools.
 * Returns the counts, and the parts that had no matching material.
 *
 * @mcp destructive
 */
export const syncAssemblyToOperation = defineServiceFn({
  input: z.object({ id: z.string(), operationId: z.string().min(1) }),
  permission: utils.syncAssemblyToOperationPermission,

  async run(ctx, { id, operationId }) {
    const operation = await ctx.asCaller.supabase
      .from("jobOperation")
      .select("id, job(status)")
      .eq("id", operationId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (operation.error || !operation.data) {
      return new NotFoundError({
        message: "Operation not found",
        cause: operation.error
      });
    }
    if (isJobLocked(operation.data.job?.status)) {
      return new RuleError({
        message: "This job is locked — steps can't be synced to it"
      });
    }
    const synced = await Result.tryPromise({
      try: () =>
        service.syncAssemblyInstructionToOperation(ctx.asSystem.pg, {
          assemblyInstructionId: id,
          operationId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (synced.isErr()) {
      return new RuleError({
        message: getErrorMessage(
          synced.error,
          "Failed to sync assembly to BOP"
        ),
        cause: synced.error
      });
    }
    return synced.value;
  }
});
/**
 * Create jobs for the Make to Order lines of a sales order that have none.
 *
 * @remarks
 * One job per lot (the item's batch size) for every Make to Order line of
 * order `orderId` that has no job yet, each with the line's configuration and
 * its quote line's method (the item's when the line was reconfigured). A line
 * whose item an unreleased change notice holds gets no job. A line that is
 * refused or fails is named in the refusal; the jobs made for the other lines
 * stay.
 *
 * @mcp
 */
export const convertSalesOrderLinesToJobs = defineServiceFn({
  input: z.object({ orderId: z.string() }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { orderId }) {
    const companyId = ctx.company.id;
    const owned = await service.requireOwnRecords(ctx, [
      ["salesOrder", orderId, "sales order"]
    ]);
    if (owned) return owned;

    const lines = await ctx.asSystem.supabase
      .from("salesOrderLine")
      .select("itemId")
      .eq("salesOrderId", orderId)
      .eq("companyId", companyId)
      .not("itemId", "is", null);
    if (lines.error) {
      return new InternalError({
        message: "Failed to read the order lines",
        cause: lines.error
      });
    }
    const unreleased = await getUnreleasedChangeOrderItems(
      ctx.asSystem.supabase,
      {
        itemIds: [...new Set(lines.data.map((line) => line.itemId!))],
        companyId
      }
    );
    if (unreleased.error)
      return new InternalError({ message: unreleased.error });

    const converted = await service.convertSalesOrderLinesToJobs(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        orderId,
        companyId,
        userId: ctx.auditUserId,
        refusedItems: new Map(
          unreleased.data.map((held) => [
            held.itemId,
            `${unreleasedChangeOrderItemsMessage([held])} A job cannot be made for it.`
          ])
        )
      }
    );
    if (converted.error) {
      return new RuleError({
        message: `Failed to convert sales order lines to jobs: ${
          typeof converted.error === "string"
            ? converted.error
            : converted.error.message
        }`,
        cause: converted.error
      });
    }
    return { orderId };
  }
});

/**
 * Create a job for one sales order line.
 *
 * @remarks
 * The line must be on order `salesOrderId`, and the job's records this
 * company's; refused for an item an unreleased change notice holds and for a
 * Make to Asset item that cannot complete to an asset. The order line's
 * configuration wins over its quote line's, and a line reconfigured on the
 * order is built from the item, not the quote's method. Not published: the
 * sales order line's Jobs form.
 */
export const createSalesOrderLineJob = defineServiceFn({
  input: salesOrderToJobValidator.safeExtend({
    customFields: customFieldsInput
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { id: _id, ...job }) {
    const companyId = ctx.company.id;
    const system = ctx.asSystem.supabase;
    const line = await system
      .from("salesOrderLine")
      .select("configuration")
      .eq("id", job.salesOrderLineId)
      .eq("salesOrderId", job.salesOrderId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to read the order line",
        cause: line.error
      });
    }
    if (!line.data) {
      return new NotFoundError({
        message: "The sales order line could not be found."
      });
    }

    const refusal = await jobCreationRefusal(ctx, job);
    if (refusal) return refusal;

    const quoteLine = job.quoteLineId
      ? await system
          .from("quoteLine")
          .select("configuration")
          .eq("id", job.quoteLineId)
          .eq("companyId", companyId)
          .maybeSingle()
      : { data: null };
    const { configuration, reconfigured } = resolveJobConfiguration(
      line.data.configuration,
      quoteLine.data?.configuration
    );

    const created = await service.insertJob(
      system,
      ctx.asSystem.pg,
      {
        ...job,
        configuration:
          configuration ?? service.parseConfiguration(job.configuration),
        jobId: job.jobId || undefined,
        fixedAssetClassId: job.fixedAssetClassId || null,
        fixedAssetId: job.fixedAssetId || null,
        companyId,
        createdBy: ctx.auditUserId
      },
      {
        methodSource:
          job.quoteId && job.quoteLineId && !reconfigured
            ? "quoteLine"
            : "item",
        source: "salesOrder"
      }
    );
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to insert job",
        cause: created.error
      });
    }
    return { id: created.data.id };
  }
});

/**
 * Delete a step of a job operation, with its slides, recorded results and part and tool links.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteJobOperationStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, { id }) {
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "step", id },
      changes: [{ op: "delete", entity: "step", id }],
      message: "Delete step"
    });
    if (isServiceError(committed)) return committed;
    return [{ id }];
  }
});

/**
 * Delete a slide (an image or model view) from a job operation step.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteJobOperationStepSlide = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, { id }) {
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "slide", id },
      changes: [{ op: "delete", entity: "slide", id }],
      message: "Delete slide"
    });
    if (isServiceError(committed)) return committed;
    return [{ id }];
  }
});

/**
 * Delete a key and value parameter from a job operation.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteJobOperationParameter = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, { id }) {
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "parameter", id },
      changes: [{ op: "delete", entity: "parameter", id }],
      message: "Delete parameter"
    });
    if (isServiceError(committed)) return committed;
    return [{ id }];
  }
});

/**
 * Delete a tool from a job operation, with its links to steps.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteJobOperationTool = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, { id }) {
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "tool", id },
      changes: [{ op: "delete", entity: "tool", id }],
      message: "Delete tool"
    });
    if (isServiceError(committed)) return committed;
    return [{ id }];
  }
});

/**
 * Delete one version of a procedure, with its steps and parameters.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it. Other versions of the procedure stay.
 *
 * @mcp destructive
 */
export const deleteProcedure = defineServiceFn({
  input: z.looseObject({ procedureId: z.string() }),
  permission: Permissions.Production.Procedures.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteProcedure(ctx.asCaller.supabase, input.procedureId)
    );
  }
});

/**
 * Delete a step of a procedure.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteProcedureStep = defineServiceFn({
  input: z.looseObject({ procedureStepId: z.string() }),
  permission: Permissions.Production.Procedures.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteProcedureStep(
        ctx.asCaller.supabase,
        input.procedureStepId,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a parameter of a procedure.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteProcedureParameter = defineServiceFn({
  input: z.looseObject({ procedureParameterId: z.string() }),
  permission: Permissions.Production.Procedures.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteProcedureParameter(
        ctx.asCaller.supabase,
        input.procedureParameterId,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a production event, reversing its journal entry first when it was posted to the GL.
 *
 * @remarks
 * If the event was posted to the GL, its journal entry is reversed first. When
 * the reversal fails or is refused, the event is not deleted. Production
 * quantities recorded against the event stay, with their link to it cleared.
 * Refused on a Paused job: none of its time changes until it is resumed.
 *
 * Fails as not applied when no event has that id.
 *
 * @mcp destructive
 */
export const deleteProductionEvent = defineServiceFn({
  input: z.looseObject({ productionEventId: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, input) {
    const event = await ctx.asCaller.supabase
      .from("productionEvent")
      .select("jobOperation(job(status))")
      .eq("id", input.productionEventId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (event.error) {
      return new InternalError({
        message: "Failed to read the event's job",
        cause: event.error
      });
    }
    if (event.data?.jobOperation?.job?.status === "Paused") {
      return new RuleError({ message: JOB_PAUSED_REFUSAL });
    }
    return unwrap(
      ctx,
      await service.deleteProductionEvent(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.productionEventId,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Undo a recorded production quantity (good, scrap or rework).
 *
 * @remarks
 * Undoes a recorded good, scrap or rework quantity, in one transaction. When the operation's good and reworked quantity drops below its target, a Done operation goes back to In Progress, and the operations its Done released (Ready, not started) go back to Waiting. A good quantity a serial unit completed also clears that unit's completion at the operation, so the shop floor can complete it again. Material the completion backflushed is not returned. It refuses in these cases:
 * - The job is Completed, Closed or Cancelled: "Cannot modify a locked job. Reopen it first."
 * - The unit it completed is already received to inventory.
 *
 * @mcp destructive
 */
export const deleteProductionQuantity = defineServiceFn({
  input: z.looseObject({ productionQuantityId: z.string() }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, input) {
    const result = await ctx.transaction((tx) =>
      service.deleteProductionQuantity(tx, input.productionQuantityId)
    );
    if (result.isErr()) return result.error;
    return result.value;
  }
});

/**
 * Get the first open operation of a job's root make method: its id and setup, labor and machine times.
 *
 * @remarks
 * Open means Todo, Ready, In Progress, Waiting or Paused. Returns null when the
 * job has none.
 *
 * @mcp read
 */
export const getActiveJobOperationByJobId = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getActiveJobOperationByJobId(
      ctx.asCaller.supabase,
      input.jobId,
      ctx.company.id
    );
  }
});

/**
 * List the active job operations at a location, optionally for chosen work centers.
 *
 * @param workCenterIds - Limit the list to these work centers.
 *
 * @mcp read
 */
export const getActiveJobOperationsByLocation = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    workCenterIds: z.array(z.string()).optional()
  }),
  permission: Permissions.Production.Priorities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getActiveJobOperationsByLocation(
        ctx.asCaller.supabase,
        input.locationId,
        input.workCenterIds
      )
    );
  }
});

/**
 * List the jobs at a location that fall between two dates.
 *
 * @param startDate - First date (YYYY-MM-DD).
 * @param endDate - Last date (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getJobsByDateRange = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    startDate: z.string(),
    endDate: z.string()
  }),
  permission: Permissions.Production.Priorities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobsByDateRange(
        ctx.asCaller.supabase,
        input.locationId,
        input.startDate,
        input.endDate
      )
    );
  }
});

/**
 * List the jobs at a location that are not scheduled yet.
 *
 * @mcp read
 */
export const getUnscheduledJobs = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: Permissions.Production.Priorities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getUnscheduledJobs(ctx.asCaller.supabase, input.locationId)
    );
  }
});

/**
 * List the production events still running (no end time), each with its operation, job, due date and sales order.
 *
 * @mcp read
 */
export const getActiveProductionEvents = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Production.Jobs.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getActiveProductionEvents(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a pause reason
 *
 * @remarks
 * A reason production events already name cannot be deleted.
 *
 * @mcp destructive
 */
export const deletePauseReason = defineServiceFn({
  input: z.looseObject({ pauseReasonId: z.string() }),
  permission: Permissions.Production.PauseReasons.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePauseReason(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.pauseReasonId
      )
    );
  }
});

/**
 * Delete a scrap reason from the list used when recording scrap.
 *
 * @remarks
 * Fails as not applied when no record has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteScrapReason = defineServiceFn({
  input: z.looseObject({ scrapReasonId: z.string() }),
  permission: Permissions.Production.ScrapReasons.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteScrapReason(
        ctx.asCaller.supabase,
        input.scrapReasonId
      )
    );
  }
});

/**
 * List an item's weekly demand projections at a location, by week.
 *
 * @remarks
 * Each row has its week's start date as `weekStart`, and the rows are sorted by
 * it. Without `periodIds` it reads the 52 weeks from the current week on, plus
 * one more when the company's and the location's current weeks differ: the
 * weeks a create takes (see `createDemandProjections`).
 *
 * @param itemId - The item.
 * @param locationId - The location.
 * @param periodIds - The weekly period ids to read (see
 * `shared_getPlanningPeriods`). Left out, it reads the weeks a create takes.
 *
 * @mcp read
 */
export const getDemandProjections = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    periodIds: z.array(z.string()).optional()
  }),
  permission: Permissions.Production.DemandForecasts.View,
  async run(ctx, input) {
    return unwrap(ctx, await service.getDemandProjectionWeeks(ctx, input));
  }
});

const demandProjectionInput = z.object({
  itemId: z.string().min(1),
  locationId: z.string().min(1),
  weeks: z
    .array(
      z.object({
        weekStart: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Use YYYY-MM-DD" }),
        quantity: z.number().min(0)
      })
    )
    .min(1)
});

/**
 * Create the demand projections of an item at a location.
 *
 * @remarks
 * Needs demand forecasting (the FORECAST feature). A projection is a weekly
 * quantity the planning run counts as demand. A week is named by its start
 * date, a Sunday (a Monday when the company's planning weeks start on Monday,
 * `settings_updatePlanningSettings`), among the 52 weeks from this week on in
 * the company's time zone or in the location's (the two can differ by a
 * week). The week before
 * them is skipped and not written: a form left open over a week boundary
 * still sends it. Only weeks above 0 are written, and at least one must be.
 * A week the item already has is overwritten.
 *
 * @param itemId - The item.
 * @param locationId - The location.
 * @param weeks - The weekly quantities: `weekStart` (YYYY-MM-DD, the first day
 * of a planning week) and `quantity`.
 * @returns The weeks written, each with its period id (see production_getDemandProjections).
 *
 * @mcp
 */
export const createDemandProjections = defineServiceFn({
  input: demandProjectionInput,
  permission: Permissions.Production.DemandForecasts.Create,
  async run(ctx, input) {
    const rows = await service.planDemandProjections(ctx, input);
    if (isServiceError(rows)) return rows;
    const positive = rows.filter((row) => row.forecastQuantity > 0);
    if (positive.length === 0) {
      return new ValidationError({
        message: "No forecast quantities provided"
      });
    }
    return service.writeDemandProjections(ctx, input, positive);
  }
});

/**
 * Set weeks of an item's demand projections at a location.
 *
 * @remarks
 * Needs demand forecasting (the FORECAST feature). Every week sent is
 * written: 0 removes its projection. Weeks not sent keep their quantity. A
 * week is named by its start date, the first day of a planning week, among
 * the weeks a create takes (see `createDemandProjections`); the week before
 * them is skipped, as a create skips it.
 *
 * @param itemId - The item.
 * @param locationId - The location.
 * @param weeks - The weekly quantities: `weekStart` (YYYY-MM-DD, the first day
 * of a planning week) and `quantity`.
 * @returns The weeks written, each with its period id (see production_getDemandProjections).
 *
 * @mcp
 */
export const updateDemandProjections = defineServiceFn({
  input: demandProjectionInput,
  permission: Permissions.Production.DemandForecasts.Edit,
  async run(ctx, input) {
    const rows = await service.planDemandProjections(ctx, input);
    if (isServiceError(rows)) return rows;
    return service.writeDemandProjections(ctx, input, rows);
  }
});

/**
 * Delete an item's demand projections at a location.
 *
 * @remarks
 * Needs demand forecasting (the FORECAST feature). Removes the weeks a
 * create takes (see `createDemandProjections`); earlier weeks stay.
 *
 * @param itemId - The item.
 * @param locationId - The location.
 * @returns The weeks cleared, each with its period id and a quantity of 0.
 *
 * @mcp destructive
 */
export const deleteDemandProjections = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    locationId: z.string().min(1)
  }),
  permission: Permissions.Production.DemandForecasts.Full,
  async run(ctx, input) {
    const refused = await service.refuseUnlessItemAndLocationOwned(ctx, input);
    if (refused) return refused;
    const formWeeks = await service.demandProjectionFormWeeks(
      ctx,
      input.locationId
    );
    return service.clearDemandProjections(ctx, input, formWeeks);
  }
});

/**
 * Get dated demand forecasts for a management report
 *
 * @remarks Returns one row per item and week for the selected location. Forecast
 * quantity is the original planner forecast; consumed quantity is the portion
 * matched to open sales orders or job materials by MRP. Remaining quantity is
 * their nonnegative difference.
 * Results are ordered by week and item in fixed pages of 100. Pass nextCursor
 * from one response as cursor on the next request; null means the report is complete.
 *
 * @param locationId - Location whose forecasts to read.
 * @param itemId - Optional item to narrow the report.
 * @param startDate - Optional first week start date, in YYYY-MM-DD format.
 * @param endDate - Optional last week start date, in YYYY-MM-DD format.
 * @param cursor - Opaque nextCursor returned by the previous page.
 * @mcp read
 */
export const getDemandForecastReport = defineServiceFn({
  input: z.object({
    locationId: z.string().min(1),
    itemId: z.string().min(1).optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    cursor: z.string().min(1).optional()
  }),
  permission: Permissions.Production.DemandForecasts.View,
  async run(ctx, input) {
    if (input.startDate && input.endDate && input.startDate > input.endDate) {
      return new ValidationError({
        message: "startDate must be on or before endDate"
      });
    }
    const cursorKeys = [
      "demandForecastReport:v1",
      ctx.company.id,
      input.locationId,
      input.itemId ?? "",
      input.startDate ?? "",
      input.endDate ?? ""
    ];
    const cursor = decodeCursor(input.cursor ?? null);
    const cursorStartDate = cursor?.values[0];
    const cursorItemId = cursor?.values[1];
    if (
      input.cursor &&
      (!cursor ||
        cursor.keys.length !== cursorKeys.length ||
        cursor.keys.some((key, index) => key !== cursorKeys[index]) ||
        cursor.values.length !== 2 ||
        typeof cursorStartDate !== "string" ||
        !z.iso.date().safeParse(cursorStartDate).success ||
        typeof cursorItemId !== "string" ||
        !cursorItemId ||
        !cursor.id)
    ) {
      return new ValidationError({
        message: "Invalid demand forecast cursor"
      });
    }
    return service.getDemandForecastReport(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      locationId: input.locationId,
      itemId: input.itemId,
      startDate: input.startDate,
      endDate: input.endDate,
      cursorKeys,
      after:
        typeof cursorStartDate === "string" &&
        typeof cursorItemId === "string" &&
        cursor
          ? {
              startDate: cursorStartDate,
              itemId: cursorItemId,
              id: cursor.id
            }
          : undefined
    });
  }
});

/**
 * List the files of a job and, when given, those of its sales order or quote line and its item.
 *
 * @remarks
 * Each file has a `bucket`: `job`, `opportunity-line` or `parts`.
 *
 * @param id - The job.
 * @param salesOrderLineId - Also list this sales order line's files. When it is
 * not set, the files of `quoteLineId` are listed instead.
 * @param quoteLineId - Also list this quote line's files, when there is no
 * sales order line.
 * @param itemId - Also list this item's files.
 *
 * @mcp read
 */
export const getJobDocuments = defineServiceFn({
  input: z.looseObject({
    id: z.string().nullable(),
    salesOrderLineId: z.string().nullable().optional(),
    quoteLineId: z.string().nullable().optional(),
    itemId: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getJobDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build()
    );
  }
});

/**
 * List the files of a job, its sales order or quote line, and its item.
 *
 * @remarks
 * Each file has a `bucket`: `job`, `opportunity-line` or `parts`.
 *
 * @param job - The job: its `id`, `salesOrderLineId` and `quoteLineId`.
 * @param itemId - The job's item.
 *
 * @mcp read
 */
export const getJobDocumentsWithItemId = defineServiceFn({
  input: z.looseObject({
    job: z.looseObject({
      id: z.string().nullable(),
      salesOrderLineId: z.string().nullable(),
      quoteLineId: z.string().nullable()
    }),
    itemId: z.string()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getJobDocumentsWithItemId(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input.job).build(),
      input.itemId
    );
  }
});

/**
 * Get a job's full row from the jobs view.
 *
 * @mcp read
 */
export const getJob = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(ctx, await service.getJob(ctx.asCaller.supabase, input.id));
  }
});

/**
 * Forecast when a job would finish if it ran first at its location, and what limits it.
 *
 * @remarks
 * A what-if: nothing is saved. Returns `projectedCompletionAt` and `cause`, or
 * null when the job is not Ready, In Progress or Paused.
 *
 * @mcp read
 */
export const getJobExpediteForecast = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobExpediteForecast(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.jobId,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Get the job that owns an operation: its id, company id and customer id.
 *
 * @mcp read
 */
export const getJobByOperationId = defineServiceFn({
  input: z.looseObject({ operationId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobByOperationId(
        ctx.asCaller.supabase,
        input.operationId
      )
    );
  }
});

/**
 * List the purchase order lines raised for a job, with their purchase order and job operation.
 *
 * @mcp read
 */
export const getJobPurchaseOrderLines = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobPurchaseOrderLines(ctx.asCaller.supabase, input.jobId)
    );
  }
});

/**
 * List the open jobs at a location that fill a sales order, with where each one ships.
 *
 * @remarks
 * Ordered by the plant-calendar day the jobs complete. This is the Outbound
 * report.
 *
 * @param timeZone - The time zone that decides which calendar day a job
 * completes on.
 * @param throughDate - The last completion day to include (YYYY-MM-DD). Null
 * reads every open job.
 *
 * @mcp read
 */
export const getCompletionJobs = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    timeZone: z.string(),
    throughDate: z.string().nullable(),
    search: z.string().nullable()
  }),
  permission: Permissions.Production.Outbound.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCompletionJobs(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the live capacity reservations of work centers and other resources across jobs.
 *
 * @remarks
 * Reservations of jobs that are Cancelled, Completed or Closed are left out.
 *
 * @param locationId - Keep only reservations of jobs at this location.
 *
 * @mcp read
 */
export const getCapacityReservationsForResources = defineServiceFn({
  input: z.looseObject({
    locationId: z.string().optional(),
    window: z
      .looseObject({ from: z.string(), to: z.string() })
      .describe(
        "Explicit [from, to) instant window (ISO strings) for the resource Gantt's day/week/shift views — returns reservations that OVERLAP it. Omit to keep the default forward horizon (everything ending within the last day onward)."
      )
      .optional()
  }),
  permission: Permissions.Production.Forecast.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCapacityReservationsForResources(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId,
        payload(ctx, input.window).build()
      )
    );
  }
});

/**
 * List the open maintenance dispatches that take a work center offline.
 *
 * @remarks
 * Completed and Cancelled dispatches are left out. Each row has the dispatch's
 * work center and its planned and actual times.
 *
 * @param locationId - Keep only dispatches at this location.
 *
 * @mcp read
 */
export const getMaintenanceDowntimeForResources = defineServiceFn({
  input: z.looseObject({ locationId: z.string().optional() }),
  permission: Permissions.Production.Forecast.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceDowntimeForResources(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * List jobs from the jobs view, newest job number first.
 *
 * @param search - Keep only jobs whose job number contains this text.
 *
 * @mcp read
 */
export const getJobs = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getJobs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the jobs made for a sales order line, oldest first.
 *
 * @mcp read
 */
export const getJobsBySalesOrderLine = defineServiceFn({
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobsBySalesOrderLine(
        ctx.asCaller.supabase,
        input.salesOrderLineId
      )
    );
  }
});

/**
 * List every job as its id and job number.
 *
 * @param statuses - Keep only jobs in these statuses.
 *
 * @mcp read
 */
export const getJobsList = defineServiceFn({
  input: z.looseObject({
    statuses: z
      .array(
        z.enum([
          "Draft",
          "Ready",
          "In Progress",
          "Paused",
          "Completed",
          "Cancelled",
          "Overdue",
          "Due Today",
          "Planned",
          "Closed"
        ])
      )
      .optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobsList(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.statuses).build()
      )
    );
  }
});

/**
 * Get a job make method, with its item's type, revision, thumbnail and model.
 *
 * @mcp read
 */
export const getJobMakeMethodById = defineServiceFn({
  input: z.looseObject({ jobMakeMethodId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobMakeMethodById(
        ctx.asCaller.supabase,
        input.jobMakeMethodId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the root make method of a job, with its item's type and revision.
 *
 * @mcp read
 */
export const getRootMakeMethod = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRootMakeMethod(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a job's materials with the quantity on hand at a location and the quantity on order.
 *
 * @remarks
 * Every material of the job is returned: the list is not paged.
 *
 * @param locationId - The location whose stock is counted.
 * @param search - Keep only materials whose item number, name or description
 * contains this text.
 *
 * @mcp read
 */
export const getJobMaterialsWithQuantityOnHand = defineServiceFn({
  input: z.looseObject({
    jobId: z.string(),
    locationId: z.string(),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobMaterialsWithQuantityOnHand(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id,
        input.locationId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the item id of each material on a job.
 *
 * @mcp read
 */
export const getJobMaterialItemIds = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobMaterialItemIds(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the procurement status of a job's materials, by material id: purchase order lines, supply jobs and shortfall.
 *
 * @remarks
 * Returns an empty map for a Draft, Completed, Cancelled or Closed job.
 *
 * @param materials - The job's materials, as
 * `production_getJobMaterialsWithQuantityOnHand` returns them.
 * @param jobStatus - The job's status.
 * @param locationId - The location whose stock and incoming supply are counted.
 * @param asOfDate - The date to judge supply as of (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getJobOrderStatusMap = defineServiceFn({
  input: z.looseObject({
    jobId: z.string(),
    locationId: z.string(),
    jobStatus: z.string().nullable(),
    materials: z.array(
      z.looseObject({
        description: z.string(),
        estimatedQuantity: z.number().nullable(),
        id: z.string(),
        itemReadableId: z.string(),
        itemScrapPercentage: z.number(),
        itemTrackingType: z.enum([
          "Inventory",
          "Non-Inventory",
          "Serial",
          "Batch"
        ]),
        jobMakeMethodId: z.string(),
        jobMaterialItemId: z.string(),
        methodType: z.enum([
          "Purchase to Order",
          "Pull from Inventory",
          "Make to Order"
        ]),
        name: z.string(),
        quantityFromProductionOrderInStorageUnit: z.number(),
        quantityFromProductionOrderNotInStorageUnit: z.number(),
        quantityInTransitToStorageUnit: z.number(),
        quantityIssued: z.number().nullable(),
        quantityOnHandInStorageUnit: z.number(),
        quantityOnHandNotInStorageUnit: z.number(),
        quantityOnProductionOrder: z.number(),
        quantityOnPurchaseOrder: z.number(),
        quantityOnSalesOrder: z.number(),
        quantityPerParent: z.number(),
        storageUnitId: z.string().nullable(),
        storageUnitName: z.string().nullable(),
        substitutedFromItemId: z.string().nullable(),
        thumbnailPath: z.string().nullable(),
        type: z.enum([
          "Part",
          "Service",
          "Material",
          "Tool",
          "Fixture",
          "Consumable"
        ]),
        unitOfMeasureCode: z.string().nullable()
      })
    ),
    asOfDate: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getJobOrderStatusMap(
      ctx.asCaller.supabase,
      input.jobId,
      ctx.company.id,
      input.locationId,
      input.jobStatus,
      payload(ctx, input.materials).build(),
      input.asOfDate
    );
  }
});

/**
 * Get a job's method as a tree: its materials, with the materials of made sub-assemblies as children.
 *
 * @mcp read
 */
export const getJobMethodTree = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getJobMethodTree(ctx.asCaller.supabase, input.jobId)
    );
  }
});

/**
 * List the materials of a job make method in order, with each one's links to operation steps.
 *
 * @mcp read
 */
export const getJobMaterialsByMethodId = defineServiceFn({
  input: z.looseObject({ jobMakeMethodId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobMaterialsByMethodId(
        ctx.asCaller.supabase,
        input.jobMakeMethodId
      )
    );
  }
});

/**
 * List a job's operations, with the parent material and item of their make method.
 *
 * @param search - Keep only operations whose description contains this text.
 *
 * @mcp read
 */
export const getJobOperations = defineServiceFn({
  input: z.looseObject({
    jobId: z.string(),
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getJobOperations(
        ctx.asCaller.supabase,
        input.jobId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the dependencies between a job's operations: each `operationId` and the `dependsOnId` it waits for.
 *
 * @mcp read
 */
export const getJobOperationDependencies = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationDependencies(
        ctx.asCaller.supabase,
        input.jobId
      )
    );
  }
});

/**
 * Get the files operators attached to File steps, as a map of job operation id to file paths.
 *
 * @mcp read
 */
export const getJobOperationAttachments = defineServiceFn({
  input: z.looseObject({ jobOperationIds: z.array(z.string()) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getJobOperationAttachments(
      ctx.asCaller.supabase,
      payload(ctx, input.jobOperationIds).build()
    );
  }
});

/**
 * List a job's operations in order as id, description and order.
 *
 * @mcp read
 */
export const getJobOperationsList = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationsList(ctx.asCaller.supabase, input.jobId)
    );
  }
});

/**
 * Get a job method's live operations and job
 *
 * @remarks
 * The execution state the method editor shows beside a job method's rows:
 * each operation's status, assignee, dates and batch, and the job's item,
 * sales order line, customer and status.
 *
 * @param jobMakeMethodId - The job make method whose operations to read.
 */
export const getJobMethodLive = defineServiceFn({
  input: z.object({ jobMakeMethodId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    const { data, error } = await service.getJobMethodLive(
      ctx.asCaller.supabase,
      input.jobMakeMethodId,
      ctx.company.id
    );
    if (error)
      return new InternalError({
        message: "The job's operations could not be read",
        cause: error
      });
    const operations = data.map(({ job: _job, ...operation }) => operation);
    return { operations, job: data[0]?.job ?? null };
  }
});

/**
 * List a make method's operations in order, each with its batch, tools, parameters and steps.
 *
 * @mcp read
 */
export const getJobOperationsByMethodId = defineServiceFn({
  input: z.looseObject({ jobMakeMethodId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationsByMethodId(
        ctx.asCaller.supabase,
        input.jobMakeMethodId
      )
    );
  }
});

/**
 * List the step records of a job's operations: what operators recorded on each step.
 *
 * @param search - Keep only records whose step name or operation description
 * contains this text.
 *
 * @mcp read
 */
export const getJobOperationStepRecords = defineServiceFn({
  input: z.looseObject({
    jobId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getJobOperationStepRecords(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

const inspectionTargetInput = z
  .object({
    serialNumber: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("The unit's serial number. Use it for a serial part."),
    jobId: z
      .string()
      .min(1)
      .optional()
      .describe("The job's id, for a part without serial numbers."),
    unit: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "With jobId: which unit of the operation, from 1. Required when the operation makes more than one."
      ),
    stepKey: z
      .string()
      .trim()
      .min(1)
      .describe("The Inspection step's key, set on the step in its method.")
  })
  .refine((t) => !!t.serialNumber !== !!t.jobId, {
    message: "Send either serialNumber or jobId"
  })
  .refine((t) => t.unit === undefined || !!t.jobId, {
    message: "unit goes with jobId: a serial number names its unit"
  });

/**
 * Create upload links for an inspection result's files
 *
 * @remarks
 * First of two calls to record a result from a device or station script.
 * Names the step the same way as `production_recordInspectionResult`, and
 * returns one signed upload link per file, in the step's own folder. Upload
 * each file to its `signedUrl` with an HTTP PUT and its content type, then
 * send each `path` with its `captureId` to `production_recordInspectionResult`.
 * A link expires after 2 hours. A file that is never recorded is deleted by
 * the nightly cleanup.
 *
 * @param target - The unit and step: `serialNumber` (or `jobId` and `unit`) and `stepKey`.
 * @param files - One entry per file: its `captureId` (a file id of the step's spec) and `fileName`.
 * @returns One `{ captureId, path, signedUrl, token }` per file.
 *
 * @mcp
 */
export const createInspectionResultUploads = defineServiceFn({
  input: z.object({
    target: inspectionTargetInput,
    files: z
      .array(
        z.object({
          captureId: z.string().min(1),
          fileName: z.string().trim().min(1).max(200)
        })
      )
      .min(1)
      .max(20)
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, input) {
    const resolved = await resolveInspectionTarget(
      ctx.asSystem.pg,
      ctx.company.id,
      inspectionTargetOf(input.target)
    );
    if (resolved.error) {
      return refusal(resolved.error.category, {
        message: resolved.error.message
      });
    }
    const { spec, folder } = resolved.data;
    const captureIds = new Set(spec.files.map((file) => file.id));
    const unknown = input.files.find((file) => !captureIds.has(file.captureId));
    if (unknown) {
      return new ValidationError({
        message: `File '${unknown.captureId}' is not part of this step`
      });
    }
    const bucket = storage(ctx.asSystem.supabase).company(ctx.company.id);
    const links = await Promise.all(
      input.files.map(async (file) => {
        const path = inspectionUploadPath(folder, file.fileName, nanoid());
        const signed = await bucket.createSignedUploadUrl(path);
        return { captureId: file.captureId, path, signed };
      })
    );
    const failed = links.find((link) => link.signed.error);
    if (failed) {
      return new InternalError({
        message: "Could not create an upload link",
        cause: failed.signed.error
      });
    }
    return links.map((link) => ({
      captureId: link.captureId,
      path: link.path,
      signedUrl: link.signed.data!.signedUrl,
      token: link.signed.data!.token
    }));
  }
});

/**
 * Record an inspection result
 *
 * @remarks
 * Records one attempt at one position of one unit on an Inspection step whose
 * source is `device` or `either`: its verdict, metrics, extra data and files.
 * Without a `verdict`, Carbon passes the result when every metric is within
 * the step's limits. Each metric is stored with the limits in force now.
 * The unit's step passes once the latest attempt at every position passes.
 *
 * Safe to retry: send the same `idempotencyKey` (a station can use the raw
 * file's name) and the first answer comes back with `replayed: true`. The
 * same key with a different request is refused.
 *
 * @param idempotencyKey - Unique per result in the company, up to 200 characters.
 * @param target - The unit and step: `serialNumber` (or `jobId` and `unit`) and `stepKey`.
 * @param position - A position key of the step; required when the step has positions.
 * @param attempt - The attempt number at this position; left out, the next one.
 * @param metrics - Metric key to number; only keys the step defines.
 * @param data - Anything else worth keeping (failure mode, settings), up to 64 KB.
 * @param failureReason - Why a failed result failed, shown to the operator, up to 500 characters. Only on a Fail; left out when the limits fail a result, Carbon names the metrics outside them.
 * @param files - `{ captureId, path }` per uploaded file, from `production_createInspectionResultUploads`.
 * @returns The result, its files, and the step's `outcome` for the unit.
 *
 * @mcp
 */
export const recordInspectionResult = defineServiceFn({
  input: z.object({
    idempotencyKey: z.string().trim().min(1).max(200),
    target: inspectionTargetInput,
    position: z.string().trim().min(1).nullable().optional(),
    attempt: z.number().int().min(1).nullable().optional(),
    occurredAt: z.iso.datetime({ offset: true }).nullable().optional(),
    verdict: z.enum(["Pass", "Fail"]).nullable().optional(),
    metrics: z.record(z.string(), z.number().finite()).optional(),
    data: z.record(z.string(), z.unknown()).nullable().optional(),
    failureReason: z.string().trim().min(1).max(500).nullable().optional(),
    files: z
      .array(
        z.object({ captureId: z.string().min(1), path: z.string().min(1) })
      )
      .max(20)
      .optional(),
    source: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .default("api")
      .describe(
        "The station or app that sent the result, e.g. 'kolver-seating'."
      )
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, input) {
    if (input.source === "mes") {
      return new ValidationError({
        message: "source 'mes' is reserved for the MES"
      });
    }
    const recorded = await recordResult(
      { db: ctx.asSystem.pg, client: ctx.asSystem.supabase },
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        channel: "api",
        input: { ...input, target: inspectionTargetOf(input.target) }
      }
    );
    if (recorded.error) {
      return refusal(recorded.error.category, {
        message: recorded.error.message
      });
    }
    // A result that decides the unit records its step, which issues the
    // untracked parts the step owns, as an operator's record does.
    if (!recorded.data.replayed && recorded.data.outcome.passed !== null) {
      await service.queueStepRecordBackflush(
        ctx,
        recorded.data.result.jobOperationStepId
      );
    }
    return recorded.data;
  }
});

/**
 * List inspection results
 *
 * @remarks
 * Inspection results across jobs, oldest first, for analysis and export. Each
 * row has its job, step, serial number, position, attempt, verdict, metrics
 * (with the limits in force when recorded) and extra data. Filter by any mix
 * of `stepKey`, `jobId`, `serialNumber`, `position`, `verdict` and an
 * `occurredAt` range. Pages by cursor: pass `nextCursor` to get the next page;
 * it is null on the last page.
 *
 * @param limit - Rows per page, up to 500 (default 100).
 * @param cursor - The `nextCursor` of the previous page.
 * @param includeFiles - Also list each result's file paths.
 *
 * @mcp read
 */
export const getInspectionResults = defineServiceFn({
  input: z.object({
    stepKey: z.string().trim().min(1).optional(),
    jobId: z.string().min(1).optional(),
    serialNumber: z.string().trim().min(1).optional(),
    position: z.string().trim().min(1).optional(),
    verdict: z.enum(["Pass", "Fail"]).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.number().int().min(1).max(500).default(100),
    cursor: z.string().min(1).optional(),
    includeFiles: z.boolean().default(false)
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    const { limit, cursor, includeFiles, ...filters } = input;
    const page = await listInspectionResults(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      filters,
      limit,
      cursor,
      includeFiles
    });
    if (page.error) {
      return refusal(page.error.category, { message: page.error.message });
    }
    return page.data;
  }
});

/**
 * Record a work-instruction step's result for one unit.
 *
 * @remarks
 * Runs what the MES record window runs, with the same checks, and records the
 * result against the operator: the signed-in caller, or the `employeeId` an
 * API key names (code `OperatorRequired` without it). Recording a
 * step the unit already has rewrites its result. Refused for a serial part
 * when no open unit is named (code `UnitRequired`), a unit not open at the
 * operation (`UnitNotOpen`), a missing required ability (`AbilityRequired`),
 * a Measurement with no `numericValue`, an Inspection with no result or
 * without its required photos, and a step that records a result per position
 * (send those with `production_recordInspectionResult`). Recording a step
 * queues the issue of one unit's worth of the untracked parts the step owns;
 * an issue that fails (e.g. not enough stock) never undoes the record, and
 * the part stays to be issued by hand.
 *
 * @param jobOperationStepId - The step, as `production_getJobOperationsByMethodId` lists an operation's steps.
 * @param trackedEntityId - The serial unit the step is recorded for. Required for a serial part when more than one unit is open.
 * @param index - The unit (0-based) of a part that is not serial-tracked. Defaults to 0.
 * @param value - The result of a Value or List step, or a File step's uploaded file.
 * @param numericValue - The result of a Measurement step.
 * @param booleanValue - The result of a Checkbox step, or an Inspection's pass (true) or fail (false).
 * @param userValue - A Person step's person, by user id.
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @param files - An Inspection step's photos, already uploaded to the company's private bucket under `{companyId}/job/{operationId}/{stepId}/`, each with the `photoCaptureId` it answers. Left out on a re-record, the record keeps its photos.
 * @returns `id`, the record; `index`, the unit it is keyed by; and `correction`, the correction the result maps to (with the unit's earlier uses of it), or null.
 *
 * @mcp
 */
export const recordJobOperationStep = defineServiceFn({
  input: z.object({
    jobOperationStepId: z.string().min(1),
    trackedEntityId: z.string().optional(),
    index: z.number().int().min(0).default(0),
    value: z.string().optional(),
    numericValue: z.number().optional(),
    booleanValue: z.boolean().optional(),
    userValue: z.string().optional(),
    files: z
      .array(
        z.object({
          path: z.string().min(1),
          photoCaptureId: z.string().optional()
        })
      )
      .max(MAX_PHOTO_CAPTURES)
      .default([]),
    ...floorOperatorInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, { employeeId, ...input }) {
    const floor = await service.floorContext(ctx, employeeId);
    const recorded = await stepRecord.recordStep(
      service.floorWriteDeps(floor),
      {
        ...input,
        companyId: floor.company.id,
        userId: floor.auditUserId
      }
    );
    if (!recorded.ok) return service.floorError(recorded);
    await service.queueStepRecordBackflush(floor, input.jobOperationStepId);
    return {
      id: recorded.id,
      index: recorded.index,
      correction: recorded.correction
    };
  }
});

/**
 * Delete a step record.
 *
 * @remarks
 * Runs what the MES record window's delete runs. Deletes only a record the
 * operator made (the signed-in caller, or the `employeeId` an API key names:
 * code `OperatorRequired` without it), except a step that records results
 * per position, whose record any operator may clear with the unit's results;
 * another person's record, or one that is gone, is not found. Refused when the operator lacks the
 * operation's required ability (code `AbilityRequired`). The record's photos
 * go with it. Parts the step's record issued stay issued.
 *
 * @param id - The step record, as `production_recordJobOperationStep` or `production_getJobOperationStepRecords` returned it.
 * @param employeeId - The operator who did the work, by user id. Required with an API key (code `OperatorRequired` without it); a signed-in operator leaves it out.
 * @returns `id`, the deleted record.
 *
 * @mcp destructive
 */
export const deleteJobOperationStepRecord = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    ...floorOperatorInput
  }),
  permission: Permissions.Production.Jobs.Edit,

  async run(ctx, input) {
    const floor = await service.floorContext(ctx, input.employeeId);
    const deleted = await stepRecord.deleteOperatorStepRecord(
      service.floorWriteDeps(floor),
      { id: input.id, companyId: floor.company.id, userId: floor.auditUserId }
    );
    if (!deleted.ok) return service.floorError(deleted);
    return { id: deleted.id };
  }
});

/**
 * Estimate how long each step of a job operation took.
 *
 * @remarks
 * Estimates how long each step of a job operation took, from the times its steps were recorded. A step's time is measured from the same operator's previous step record on this operation, or from their latest clock-in to it, whichever is later. Steps recorded at the same instant (a manager's Complete All, or a batch record) are flagged `bulk` and left out of the per-step statistics. A step's time includes any break the operator did not clock out for, and steps recorded together after the work was done read as near zero.
 *
 * @param jobOperationId - The job operation whose steps to time.
 * @returns `steps`: each step in order, with the number of timed units and the average, median, minimum and maximum seconds. `records`: every step record in the order it was made, with its 0-based unit index, the operator, the seconds, what they were measured from (`previousStep`, `clockIn`, or null when there was nothing to measure from) and whether it was a `bulk` record.
 *
 * @mcp read
 */
export const getJobOperationStepTimings = defineServiceFn({
  input: z.object({ jobOperationId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    const timings = unwrap(
      ctx,
      await service.getJobOperationStepTimings(
        ctx.asCaller.supabase,
        input.jobOperationId,
        ctx.company.id
      )
    );
    if (isServiceError(timings)) return timings;
    if (!timings)
      return new NotFoundError({ message: "Job operation not found" });
    return timings;
  }
});

/**
 * List a job's outside processing operations as id and description.
 *
 * @mcp read
 */
export const getOutsideOperationsByJobId = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOutsideOperationsByJobId(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a procedure with its steps and parameters.
 *
 * @mcp read
 */
export const getProcedure = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Procedures.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProcedure(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the other versions of a procedure, newest first.
 *
 * @param name - The procedure's name.
 * @param version - The version to leave out: the one you already have.
 *
 * @mcp read
 */
export const getProcedureVersions = defineServiceFn({
  input: z.looseObject({ name: z.string(), version: z.number() }),
  permission: Permissions.Production.Procedures.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProcedureVersions(
        ctx.asCaller.supabase,
        payload(ctx, input).build(),
        ctx.company.id
      )
    );
  }
});

/**
 * List procedures, sorted by name.
 *
 * @param search - Keep only procedures whose name contains this text.
 *
 * @mcp read
 */
export const getProcedures = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Production.Procedures.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProcedures(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every procedure version as id, name, version, process id and status.
 *
 * @mcp read
 */
export const getProceduresList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Production.Procedures.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProceduresList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a production event, with its operation's description.
 *
 * @mcp read
 */
export const getProductionEvent = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProductionEvent(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the production events of the given job operations, oldest first.
 *
 * @param search - Keep only events whose operation description contains this
 * text.
 *
 * @mcp read
 */
export const getProductionEvents = defineServiceFn({
  input: z.looseObject({
    jobOperationIds: z.array(z.string()),
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProductionEvents(
        ctx.asCaller.supabase,
        payload(ctx, input.jobOperationIds).build(),
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the items to plan at a location, with their weekly projection and the quantity MRP suggests to order or make.
 *
 * @param locationId - The location to plan.
 * @param periods - The weekly period ids, earliest first, from
 *   `shared_getPlanningPeriods` for the same location.
 * @param asOf - The location's today (YYYY-MM-DD).
 * @param search - Keep only items whose name or readable id contains this text.
 * @param limit - Rows per page. Left out, the read is not paged.
 * @param offset - Rows to skip, for the next page.
 * @param actionTypes - Keep only items that have an Open planning action of one
 * of these types inside their planning horizon.
 * @param actionAssignees - Keep only items with an Open planning action
 * assigned to one of these users. Combined with `actionTypes` on the same
 * action.
 *
 * @mcp read
 */
export const getProductionPlanning = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    periods: z.array(z.string()),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    asOf: z.string(),
    actionTypes: z.array(z.string()).optional(),
    actionAssignees: z.array(z.string()).optional()
  }),
  permission: Permissions.Production.MaterialPlanning.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProductionPlanning(
        ctx.asCaller.supabase,
        input.locationId,
        ctx.company.id,
        payload(ctx, input.periods).build(),
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the items at a location with their weekly production projection.
 *
 * @param locationId - The location to read.
 * @param periods - The weekly period ids, earliest first, from
 *   `shared_getPlanningPeriods` for the same location.
 * @param limit - Rows per page. Left out, the read is not paged.
 * @param offset - Rows to skip, for the next page.
 * @param search - Keep only items whose name or readable id contains this text.
 *
 * @mcp read
 */
export const getProductionProjections = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    periods: z.array(z.string()),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.DemandForecasts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProductionProjections(
        ctx.asCaller.supabase,
        input.locationId,
        payload(ctx, input.periods).build(),
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a recorded production quantity, with its operation's description.
 *
 * @mcp read
 */
export const getProductionQuantity = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProductionQuantity(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the quantities (good, scrap or rework) recorded on the given job operations, newest first.
 *
 * @param search - Keep only quantities whose operation description contains
 * this text.
 *
 * @mcp read
 */
export const getProductionQuantities = defineServiceFn({
  input: z.looseObject({
    jobOperationIds: z.array(z.string()),
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProductionQuantities(
        ctx.asCaller.supabase,
        payload(ctx, input.jobOperationIds).build(),
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the production quantities, production events and notes of the given job operations.
 *
 * @mcp read
 */
export const getProductionDataByOperations = defineServiceFn({
  input: z.looseObject({ jobOperationIds: z.array(z.string()) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getProductionDataByOperations(
      ctx.asCaller.supabase,
      payload(ctx, input.jobOperationIds).build()
    );
  }
});

/**
 * Get pause reasons list
 *
 * @mcp read
 */
export const getPauseReasonsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getPauseReasonsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get pause reason
 *
 * @mcp read
 */
export const getPauseReason = defineServiceFn({
  input: z.looseObject({ pauseReasonId: z.string() }),
  permission: Permissions.Production.PauseReasons.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPauseReason(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.pauseReasonId
      )
    );
  }
});

/**
 * Get pause reasons
 *
 * @mcp read
 */
export const getPauseReasons = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.PauseReasons.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPauseReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every scrap reason as id and name.
 *
 * @mcp read
 */
export const getScrapReasonsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getScrapReasonsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a scrap reason, including its custom fields.
 *
 * @mcp read
 */
export const getScrapReason = defineServiceFn({
  input: z.looseObject({ scrapReasonId: z.string() }),
  permission: Permissions.Production.ScrapReasons.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getScrapReason(ctx.asCaller.supabase, input.scrapReasonId)
    );
  }
});

/**
 * List scrap reasons with their custom fields, sorted by name.
 *
 * @param search - Keep only reasons whose name contains this text.
 *
 * @mcp read
 */
export const getScrapReasons = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.ScrapReasons.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getScrapReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the tracked entity (serial or batch unit) of a job's root make method.
 *
 * @remarks
 * Entities that were split are left out. Returns null when there is none.
 *
 * @mcp read
 */
export const getTrackedEntityByJobId = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrackedEntityByJobId(ctx.asCaller.supabase, input.jobId)
    );
  }
});

/**
 * List the tracked entities (serial or batch units) of a job's root make method.
 *
 * @remarks
 * Entities that were split are left out.
 *
 * @mcp read
 */
export const getTrackedEntitiesByJobId = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrackedEntitiesByJobId(
        ctx.asCaller.supabase,
        input.jobId
      )
    );
  }
});

/**
 * Get what a job has already received to inventory.
 *
 * @returns `quantityReceivedToInventory`, `trackedEntityIds` (the tracked entities its
 * receipts posted) and `issuedTrackedEntityIds` (its Consumed units booked out
 * of stock, issued or shipped, which a completion still receives unless the job
 * already received them).
 *
 * @mcp read
 */
export const getJobReceiptSnapshot = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return await service.getJobReceiptSnapshot(
      ctx.asSystem.pg,
      input.jobId,
      ctx.company.id
    );
  }
});

/**
 * Get the Production Record of a job
 *
 * @remarks
 * Returns the record to show: a saved version's snapshot, or the record built live from the job's data. It also returns `purchaseLinks`, the ids of the receipts and purchase orders the record names, by their readable ids; every saved version with its `snapshotHash` and `factsHash`, the selected version (`selected`, null for the live record), the job's readable id and status, `supersededBy` and `changedSinceConfirmed`. `supersededBy` is the version that replaced a selected Superseded version, with the time it was confirmed; it is null for any other version. `changedSinceConfirmed` is true when no version is Reviewed and something the Job owns changed since the Confirmed version (a quantity, a person or work center on an event, a material, a lot, a scrap, an output, a custom field value): its `factsHash` differs from the live one. A rename elsewhere (a person, an item, a work center, the company's address) or a new company time zone does not count. It is computed only when the live record or the Confirmed version is shown, and is false otherwise. The live record is built only for those two cases.
 *
 * It refuses in these cases:
 * - The job is not one of the company's: "The job could not be found."
 * - `version` names no saved version: "This version of the production record does not exist."
 *
 * @param jobId - The job whose Production Record to read.
 * @param version - A saved version number (a number or its digits as text), or `"live"` for the live record. With none, the Reviewed version when one exists, else the live record.
 *
 * @mcp
 */
export const getProductionRecord = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    version: z
      .union([z.literal("live"), z.coerce.number().int().positive()])
      .optional()
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, { jobId, version }) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const [job, versions, timeZone] = await Promise.all([
      service.getProductionRecordJob(db, companyId, jobId),
      service.getProductionRecordVersions(db, companyId, jobId),
      getCompanyTimeZone(db, companyId)
    ]);
    if (!job)
      return new NotFoundError({ message: "The job could not be found." });
    const reviewed = versions.find((v) => v.status === "Reviewed") ?? null;
    const confirmed = versions.find((v) => v.status === "Confirmed") ?? null;
    const selected =
      version === "live"
        ? null
        : version === undefined
          ? reviewed
          : (versions.find((v) => v.version === version) ?? undefined);
    if (selected === undefined) {
      return new NotFoundError({
        message: "This version of the production record does not exist."
      });
    }

    // The banner compares the Confirmed version with the live data, so the
    // live record is built only when it is shown or that version is.
    const comparesConfirmed =
      !reviewed && confirmed && (!selected || selected.id === confirmed.id)
        ? confirmed
        : null;
    let live: Awaited<ReturnType<typeof loadProductionRecord>> = null;
    if (!selected || comparesConfirmed) {
      live = await loadProductionRecord(db, companyId, jobId, { timeZone });
      if (!live)
        return new NotFoundError({ message: "The job could not be found." });
    }
    const record = selected
      ? await service.getProductionRecordSnapshot(db, companyId, selected.id)
      : (live?.record ?? null);
    if (!record) {
      return new NotFoundError({
        message: "This version of the production record does not exist."
      });
    }
    return {
      record,
      purchaseLinks: await service.getProductionRecordPurchaseLinks(
        db,
        companyId,
        record
      ),
      versions,
      selected,
      jobReadableId: job.jobId,
      jobStatus: job.status,
      supersededBy: service.supersedingVersion(versions, selected),
      changedSinceConfirmed:
        !!comparesConfirmed &&
        !!live &&
        productionRecordChanged(comparesConfirmed, live)
    };
  }
});

/**
 * Review the Production Record of a completed job
 *
 * @remarks
 * Opens only when the job is Completed or Closed. It builds the record from the job's data, stores it as a snapshot and sets the version to Reviewed. When a Confirmed version exists, it makes the next version and needs a correction reason. On a version that is already Reviewed, it replaces the snapshot with the current data and resets the reviewer.
 *
 * It refuses in these cases:
 * - The job is not one of the company's: "The job could not be found."
 * - The job is not Completed or Closed: "Review opens when the Job is completed."
 * - A Confirmed version exists, none is Reviewed, and `correctionReason` is empty: "A correction needs a reason."
 * - The Reviewed version changed between the read and the write: "The production record changed. Reload the page."
 *
 * @param jobId - The completed job to review.
 * @param correctionReason - Why the Confirmed version is corrected. Needed when a Confirmed version exists and none is Reviewed.
 *
 * @mcp
 */
export const reviewProductionRecord = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    correctionReason: z.string().trim().max(2000).optional()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { jobId, correctionReason }) {
    const timeZone = await getCompanyTimeZone(ctx.asSystem.pg, ctx.company.id);
    const result = await ctx.transaction((tx) =>
      service.reviewProductionRecordVersion(tx, {
        jobId,
        correctionReason: correctionReason || null,
        timeZone,
        now: datetime.timestamp()
      })
    );
    if (result.isErr()) return result.error;
    return result.value;
  }
});

/**
 * Confirm a Reviewed Production Record and supersede the previous Confirmed version.
 *
 * @remarks
 * Locks the job, then the record, and builds the record from the job's data once. The job lock stops a status change or a second confirm, not a shop-floor write: a write committed after this read lands after the confirm, and the page then shows the Job changed since that version. It refuses in these cases:
 * - The job is not one of the company's: "The job could not be found."
 * - The job is no longer Completed or Closed (it was reopened since the review): "Confirm opens when the Job is completed."
 * - The record is not one of this job's versions: "The production record could not be found."
 * - The record is not Reviewed: "Only a reviewed production record can be confirmed."
 * - The record no longer has the `snapshotHash` the caller saw, because someone reviewed it again: "The production record changed since you opened it. Reload the page."
 * - The Job's facts, read again under the locks, have another `factsHash` than the reviewed version: "The Job changed since the review. Review it again."
 * - The record changed between the checks and the write: "The production record changed. Reload the page."
 *
 * Otherwise it sets the version to Confirmed and the previous Confirmed version to Superseded, in one transaction.
 *
 * @param jobId - The job the record belongs to.
 * @param recordId - The id of the Reviewed version to confirm.
 * @param snapshotHash - The `snapshotHash` of that version as `getProductionRecord` returned it.
 *
 * @mcp
 */
export const confirmProductionRecord = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    recordId: z.string().min(1),
    snapshotHash: z.string().min(1)
  }),
  permission: Permissions.Production.Jobs.Full,
  async run(ctx, { jobId, recordId, snapshotHash }) {
    const timeZone = await getCompanyTimeZone(ctx.asSystem.pg, ctx.company.id);
    const result = await ctx.transaction((tx) =>
      service.confirmProductionRecordVersion(tx, {
        jobId,
        recordId,
        expectedHash: snapshotHash,
        timeZone,
        now: datetime.timestamp()
      })
    );
    if (result.isErr()) return result.error;
    return result.value;
  }
});

/**
 * Recalculate a job's material and operation quantities from its quantity.
 *
 * @param id - The job's id.
 *
 * @mcp
 */
export const recalculateJobRequirements = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.recalculateJobRequirements(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Run material requirements planning (MRP) for the whole company.
 *
 * @remarks
 * Plans the whole company whatever `type` and `id` name: neither narrows the
 * run. It rewrites the company's forecasts and planning actions. It reads with
 * the service role, as every MRP run does: a caller's partial view would plan
 * from part of the demand. The planning pages' Recalculate (`api+/mrp.ts`)
 * needs the same inventory update.
 *
 * When the run finishes, the jobs of items set to create their own follow it,
 * unless `type` is `job`.
 *
 * @param type - What the run is for: `company`, `location`, `job`,
 * `salesOrder`, `item` or `purchaseOrder`. `job` skips the announcement that
 * MRP completed; every other value makes it.
 * @param id - The id of the record named by `type`.
 *
 * @mcp
 */
export const runMRP = defineServiceFn({
  input: z.object({
    type: z.enum([
      "company",
      "location",
      "job",
      "salesOrder",
      "item",
      "purchaseOrder"
    ]),
    id: z.string()
  }),
  permission: Permissions.Production.MaterialPlanning.Edit,
  async run(ctx, { type, id }) {
    return unwrap(
      ctx,
      await service.runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
        type,
        id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Set the serial or batch number of a unit of a job.
 *
 * @remarks
 * Renames one tracked entity (`readableId`): the Serial and Batch Number
 * fields on the job page. The unit must be one of the job's own units or a
 * unit of one of its Make to Order sub-assemblies. Refused on a Completed,
 * Closed or Cancelled job. The value is trimmed, and an empty value clears
 * the number. It is not checked against the item's serial sequence or
 * against other units.
 *
 * @param jobId - The job (its `id`) whose unit it is.
 * @param trackedEntityId - The unit. A job's own units come from
 *   `production_getTrackedEntitiesByJobId`; a sub-assembly's from
 *   `inventory_getTrackedEntitiesByMakeMethodId`.
 * @param value - The new serial or batch number; null or empty clears it.
 * @returns The unit's id and its number.
 *
 * @mcp
 */
export const updateJobBatchNumber = defineServiceFn({
  input: z.object({
    jobId: z.string().min(1),
    trackedEntityId: z.string().min(1),
    value: z.string().nullable()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, input) {
    // As the system, as the job page always wrote it: a unit's row is
    // inventory's under RLS, and the field needs Edit on production.jobs only.
    const result = await service.updateJobBatchNumber(
      ctx.asSystem.supabase,
      ctx.company.id,
      {
        jobId: input.jobId,
        trackedEntityId: input.trackedEntityId,
        value: input.value?.trim() || null
      }
    );
    if ("error" in result) return unwrap(ctx, result);
    switch (result.status) {
      case "locked":
        return new RuleError({ message: JOB_LOCKED_MESSAGE });
      case "notUnit":
        return new NotFoundError({
          message: "The unit is not one of this job's"
        });
      case "renamed":
        return result.unit;
    }
  }
});

/**
 * List what stands between jobs and release, and the Draft or Planned Outside Processing purchase orders, in its currency, each outside supplier could use.
 *
 * @remarks
 * Returns `jobs`, one entry per job with its blocking problems (nothing to
 * make, manufacturing blocked, assemblies without operations, outside
 * operations without a supplier, Make to Asset errors, materials without a
 * storage unit) and its `supplierIds`, and `suppliers`, each with the Draft
 * purchase orders the outside operations may be added to. An order with no
 * currency is in the company's.
 *
 * @mcp read
 */
export const getJobReleaseReadiness = defineServiceFn({
  input: z.looseObject({ jobIds: z.array(z.string()) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobReleaseReadiness(
        ctx.asCaller.supabase,
        input.jobIds,
        ctx.company.id,
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Set the order of a job's materials.
 *
 * @remarks
 * Each update is its own write: a failure partway leaves the earlier ones
 * saved.
 *
 * @param updates - The materials to reorder: each has the material's `id` and
 * its new `order`.
 *
 * @mcp
 */
export const updateJobMaterialOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { updates }) {
    if (updates.length === 0) return [];
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "material", id: updates[0]!.id },
      changes: updates.map(({ id, order }) => ({
        op: "update" as const,
        entity: "material" as const,
        id,
        fields: { order }
      })),
      message: "Reorder materials"
    });
    if (isServiceError(committed)) return committed;
    return updates.map(() => null);
  }
});

/**
 * Set the order of the steps of job operations.
 *
 * @remarks
 * Each update is its own write: a failure partway leaves the earlier ones
 * saved.
 *
 * @param updates - The steps to reorder: each has the step's `id` and its new
 * `sortOrder`.
 *
 * @mcp
 */
export const updateJobOperationStepOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { updates }) {
    if (updates.length === 0) return [];
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "step", id: updates[0]!.id },
      changes: updates.map(({ id, sortOrder }) => ({
        op: "update" as const,
        entity: "step" as const,
        id,
        fields: { sortOrder }
      })),
      message: "Reorder steps"
    });
    if (isServiceError(committed)) return committed;
    return updates.map(() => null);
  }
});

/**
 * Link a kanban to a job, or clear the link.
 *
 * @remarks
 * Sets the job of kanban `id`. Fails as not applied when no kanban has that id
 * or the caller cannot change it.
 *
 * @param id - The kanban.
 * @param jobId - The job to link, or null to clear the link.
 *
 * @mcp
 */
export const updateKanbanJob = defineServiceFn({
  input: z.looseObject({ id: z.string(), jobId: z.string().nullable() }),
  permission: Permissions.Inventory.Kanbans.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateKanbanJob(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

const stepOrderInput = z.object({
  operationId: z.string(),
  updates: z.array(z.object({ id: z.string(), sortOrder: z.number() })).min(1)
});

/**
 * Reorder the steps of a quote line's operation.
 *
 * @remarks
 * All or nothing: a step that is not on `operationId` refuses the whole
 * reorder. Needs sales update, as the quote's method editor does, and
 * production update, which the step rows require.
 *
 * @mcp
 */
export const updateQuoteOperationStepOrder = defineServiceFn({
  input: stepOrderInput,
  permission: Permissions.all(
    Permissions.Sales.Quotes.Edit,
    Permissions.Production.Jobs.Edit
  ),
  async run(ctx, { operationId, updates }) {
    const ids = updates.map((update) => update.id);
    const steps = await ctx.asSystem.supabase
      .from("quoteOperationStep")
      .select("id")
      .in("id", ids)
      .eq("operationId", operationId)
      .eq("companyId", ctx.company.id);
    if (steps.error) {
      return new InternalError({
        message: "Failed to update sort order",
        cause: steps.error
      });
    }
    if (steps.data.length !== new Set(ids).size) {
      return new InternalError({
        message: `quoteOperationStep: ${new Set(ids).size - steps.data.length} of ${new Set(ids).size} rows are not on this document`
      });
    }
    const committed = await commitMethodRows(ctx, {
      type: "quote",
      on: { entity: "operation", id: operationId },
      changes: updates.map(({ id, sortOrder }) => ({
        op: "update" as const,
        entity: "step" as const,
        id,
        fields: { sortOrder }
      })),
      message: "Reorder steps"
    });
    if (isServiceError(committed)) return committed;
    return { operationId };
  }
});

/**
 * Reorder the steps of an item's make method operation.
 *
 * @remarks
 * Refused unless the method is a Draft, when the item's revision is released
 * and release control enforces it, and while a change notice holds the
 * method. All or nothing: a step that is not on `operationId` refuses the
 * whole reorder. Needs Edit on the page of the item's type, as the method
 * editor does; the step rows check the same page.
 *
 * @mcp
 */
export const updateMethodOperationStepOrder = defineServiceFn({
  input: stepOrderInput,
  permission: itemRule("Edit", { id: "operationId", from: "methodOperation" }),
  async run(ctx, { operationId, updates }) {
    const ids = [...new Set(updates.map((update) => update.id))];
    const steps = await ctx.asSystem.supabase
      .from("methodOperationStep")
      .select("id")
      .in("id", ids)
      .eq("operationId", operationId)
      .eq("companyId", ctx.company.id);
    if (steps.error) {
      return new InternalError({
        message: "Failed to update sort order",
        cause: steps.error
      });
    }
    if (steps.data.length !== ids.length) {
      return new ValidationError({
        message: "Every step must be on the operation"
      });
    }
    return commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id: operationId },
        changes: updates.map(({ id, sortOrder }) => ({
          op: "update" as const,
          entity: "step" as const,
          id,
          fields: { sortOrder }
        })),
        message: "Reorder steps"
      },
      () => ({ operationId })
    );
  }
});

/**
 * Set the order of a procedure's steps.
 *
 * @remarks
 * Each update is its own write: a failure partway leaves the earlier ones
 * saved.
 *
 * @param updates - The steps to reorder: each has the step's `id` and its new
 * `sortOrder`.
 *
 * @mcp
 */
export const updateProcedureStepOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Production.Procedures.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateProcedureStepOrder(
        ctx.asCaller.supabase,
        input.updates.map((row) => ({ ...row, updatedBy: ctx.auditUserId }))
      ))
    );
  }
});

/**
 * Create a job for an item.
 *
 * @remarks
 * Draft unless `status` is Planned; a job reaches the floor only through its
 * release. The records it names must be this company's, and it is refused for
 * an item an unreleased change notice holds and for a Make to Asset item that
 * cannot complete to an asset, as `createJob` is. `options.source` is
 * telemetry only: it records which surface raised the job.
 *
 * @mcp
 */
export const insertJob = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    quantity: z.number(),
    jobId: z.string().optional(),
    locationId: z.string().optional(),
    dueDate: z.string().optional(),
    startDate: z.string().optional(),
    priority: z.number().optional(),
    status: z.enum(["Draft", "Planned"]).optional(),
    deadlineType: z
      .enum(["ASAP", "Hard Deadline", "Soft Deadline", "No Deadline"])
      .optional(),
    storageUnitId: z.string().optional(),
    unitOfMeasureCode: z.string().optional(),
    customerId: z.string().optional(),
    salesOrderId: z.string().optional(),
    salesOrderLineId: z.string().optional(),
    quoteId: z.string().optional(),
    quoteLineId: z.string().optional(),
    modelUploadId: z.string().optional(),
    notes: optionalTiptapDoc,
    customFields: customFieldValues.optional(),
    configuration: z.record(z.string(), z.unknown()).optional(),
    fixedAssetClassId: z.string().nullable().optional(),
    fixedAssetId: z.string().nullable().optional(),
    options: z
      .looseObject({
        skipMethod: z.boolean().optional(),
        skipRecalculate: z.boolean().optional(),
        methodSource: z.enum(["item", "quoteLine"]).optional(),
        source: z
          .enum([
            "salesOrder",
            "kanban",
            "workflow",
            "unknown",
            "erp",
            "bulk",
            "mrp",
            "api"
          ])
          .nullable()
          .optional()
      })
      .optional()
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { options, ...job }) {
    const refusal = await jobCreationRefusal(ctx, job);
    if (refusal) return refusal;
    return unwrap(
      ctx,
      await service.insertJob(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        {
          ...job,
          customFields: job.customFields as NonNullable<Json> | undefined,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        },
        options
      )
    );
  }
});

/**
 * Create a step on a job operation.
 *
 * @remarks
 * Adds a step to operation `operationId`. The step's `type` says what the
 * operator records: a task, a value, a measurement, a checkbox, a timestamp, a
 * person, a list choice, a file or an inspection.
 *
 * @param operationId - The job operation the step belongs to.
 * @param unitOfMeasureCode - The unit of a Measurement step.
 * @param minValue - The lowest accepted value of a Measurement step.
 * @param maxValue - The highest accepted value of a Measurement step.
 * @param listValues - The choices of a List step.
 * @param sortOrder - The step's position among the operation's steps.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const createJobOperationStep = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1),
    name: z.string().min(1),
    description: requiredTiptapDoc,
    type: z.enum([
      "Task",
      "Value",
      "Measurement",
      "Checkbox",
      "Timestamp",
      "Person",
      "List",
      "File",
      "Inspection"
    ]),
    unitOfMeasureCode: z.string().optional(),
    minValue: z.number().nullable().optional(),
    maxValue: z.number().nullable().optional(),
    listValues: z.array(z.string()).optional(),
    ...stepResultSpecFields,
    sortOrder: z.number().min(0).optional(),
    slides: z.array(newStepSlideValidator).max(50).optional(),
    parts: z.array(newStepPartValidator).max(500).optional(),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(
    ctx,
    {
      id,
      operationId,
      updatedAt: _,
      photoCaptures,
      inspectionSpec,
      key,
      slides,
      parts,
      ...step
    }
  ) {
    const committed = await commitMethodRows(ctx, {
      type: "job",
      on: { entity: "operation", id: operationId },
      changes: [
        {
          op: "create",
          entity: "step",
          ref: "step",
          ...(id && { id }),
          parent: { id: operationId },
          fields: service.methodRowFields(
            {
              ...step,
              ...photoCapturesColumn(step.type, photoCaptures as never),
              ...inspectionSpecColumn(step.type, inspectionSpec),
              ...stepKeyColumn(key)
            },
            [],
            { create: !id }
          )
        },
        ...newStepChildChanges({ slides, parts })
      ],
      message: `Add step ${step.name}`
    });
    if (isServiceError(committed)) return committed;
    return { id: committed.created.step?.id ?? id! };
  }
});

/**
 * Change a job operation step's name, description, type or limits.
 *
 * @remarks
 * Changes the step with `id`. `operationId`, `name`, `description` and `type`
 * must be sent; other fields left out keep their value.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const updateJobOperationStep = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1),
      name: z.string().min(1),
      description: requiredTiptapDoc,
      type: z.enum([
        "Task",
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Inspection"
      ]),
      unitOfMeasureCode: z.string().optional(),
      minValue: z.number().nullable().optional(),
      maxValue: z.number().nullable().optional(),
      listValues: z.array(z.string()).optional(),
      ...stepResultSpecFields,
      sortOrder: z.number().min(0).optional(),
      id: z.string().describe("The id of the record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Jobs.Edit,
  async run(
    ctx,
    {
      id,
      operationId,
      updatedAt: _,
      photoCaptures,
      inspectionSpec,
      key,
      ...step
    }
  ) {
    return service.upsertJobMethodRow(
      ctx,
      "step",
      {
        id,
        parentId: operationId,
        fields: {
          ...step,
          ...photoCapturesColumn(step.type, photoCaptures as never),
          ...inspectionSpecColumn(step.type, inspectionSpec),
          ...stepKeyColumn(key)
        }
      },
      { update: true }
    );
  }
});

/**
 * Copy a job operation step, with its slides and its part and tool links.
 *
 * @remarks
 * What operators recorded on the step is not copied, and the copy keeps no
 * non-conformance link.
 *
 * @param id - The step to copy.
 *
 * @mcp
 */
export const duplicateJobOperationStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { id }) {
    return service.duplicateJobOperationStep(ctx, id);
  }
});

/**
 * Add a slide to a job operation step: an image or a model view, with a caption.
 *
 * @param stepId - The job operation step the slide belongs to.
 * @param annotations - Markers on the slide: each has an `id`, a position (`x`,
 * `y`) and optionally a label, a color and a tool.
 *
 * @mcp
 */
export const createJobOperationStepSlide = defineServiceFn({
  input: z.looseObject({
    stepId: z.string().min(1),
    imagePath: z.string().optional(),
    modelUploadId: z.string().optional(),
    caption: z.string().optional(),
    sortOrder: z.number().min(0).optional(),
    size: z.enum(["small", "medium", "large"]).optional(),
    annotations: z.array(slideAnnotationValidator).optional(),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { id, stepId, updatedAt: _, ...slide }) {
    return service.upsertJobMethodRow(ctx, "slide", {
      id,
      parentId: stepId,
      fields: slide
    });
  }
});

/**
 * Change a job operation step slide's image, caption, size or annotations.
 *
 * @remarks
 * Changes the slide with `id`; fields left out keep their value.
 *
 * @param annotations - Markers on the slide: each has an `id`, a position (`x`,
 * `y`) and optionally a label, a color and a tool.
 *
 * @mcp
 */
export const updateJobOperationStepSlide = defineServiceFn({
  input: z
    .looseObject({
      stepId: z.string().min(1),
      imagePath: z.string().optional(),
      modelUploadId: z.string().optional(),
      caption: z.string().optional(),
      sortOrder: z.number().min(0).optional(),
      size: z.enum(["small", "medium", "large"]).optional(),
      annotations: z.array(slideAnnotationValidator).optional(),
      id: z.string().describe("The id of the record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { id, stepId, updatedAt: _, ...slide }) {
    return service.upsertJobMethodRow(
      ctx,
      "slide",
      {
        id,
        parentId: stepId,
        fields: slide
      },
      { update: true }
    );
  }
});

/**
 * Add a key and value parameter to a job operation.
 *
 * @param operationId - The job operation the parameter belongs to.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const createJobOperationParameter = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1),
    key: z.string().min(1),
    value: z.string().min(1),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { id, operationId, updatedAt: _, ...fields }) {
    return service.upsertJobMethodRow(ctx, "parameter", {
      id,
      parentId: operationId,
      fields
    });
  }
});

/**
 * Change a job operation parameter's key or value.
 *
 * @remarks
 * Changes the parameter with `id`: its key and value.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const updateJobOperationParameter = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1),
      key: z.string().min(1),
      value: z.string().min(1),
      id: z.string().describe("The id of the record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { id, operationId, updatedAt: _, ...fields }) {
    return service.upsertJobMethodRow(
      ctx,
      "parameter",
      {
        id,
        parentId: operationId,
        fields
      },
      { update: true }
    );
  }
});

/**
 * Add a tool to a job operation, with the quantity needed.
 *
 * @param operationId - The job operation the tool is used on.
 * @param toolId - The tool's item id.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const createJobOperationTool = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1),
    toolId: z.string().min(1),
    quantity: z.number().min(0.000001),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, { id, operationId, updatedAt: _, ...fields }) {
    return service.upsertJobMethodRow(ctx, "tool", {
      id,
      parentId: operationId,
      fields
    });
  }
});

/**
 * Change the tool or quantity of a job operation tool.
 *
 * @remarks
 * Changes the tool row with `id`.
 *
 * @param toolId - The tool's item id.
 *
 * @param operationId - See production_getJobOperationsList.
 *
 * @mcp
 */
export const updateJobOperationTool = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1),
      toolId: z.string().min(1),
      quantity: z.number().min(0.000001),
      id: z.string().describe("The id of the record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { id, operationId, updatedAt: _, ...fields }) {
    return service.upsertJobMethodRow(
      ctx,
      "tool",
      {
        id,
        parentId: operationId,
        fields
      },
      { update: true }
    );
  }
});

/**
 * Link a job material to a job operation step, or unlink it.
 *
 * @remarks
 * Linking an existing link again changes its `quantity`. Unlinking deletes the
 * link; the material and the step stay.
 *
 * @param jobMaterialId - The job material (bill of material line).
 * @param jobOperationStepId - The job operation step.
 * @param linked - `true` links the material to the step; `false` removes the
 * link.
 * @param quantity - The share of the material's quantity used at this step.
 * Null or left out means the full quantity. Used only when `linked` is true.
 *
 * @mcp destructive
 */
export const setJobMaterialStepLink = defineServiceFn({
  input: z.looseObject({
    jobMaterialId: z.string(),
    jobOperationStepId: z.string(),
    linked: z.boolean(),
    quantity: z.number().nullable().optional()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { jobMaterialId, jobOperationStepId, linked, quantity }) {
    return service.setJobMaterialStepLink(ctx, {
      jobMaterialId,
      jobOperationStepId,
      linked,
      quantity
    });
  }
});

/**
 * Link a tool to a job operation step, or unlink it.
 *
 * @remarks
 * Linking adds the tool to the operation first when the operation does not have
 * it (quantity 1), then links it to the step. Unlinking removes only the link
 * to the step; the operation keeps the tool.
 *
 * @param operationId - The job operation.
 * @param toolId - The tool's item id.
 * @param jobOperationStepId - The job operation step.
 * @param linked - `true` links the tool to the step; `false` removes the link.
 *
 * @mcp destructive
 */
export const setJobOperationToolStepLink = defineServiceFn({
  input: z.looseObject({
    operationId: z.string(),
    toolId: z.string(),
    jobOperationStepId: z.string(),
    linked: z.boolean()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { operationId, toolId, jobOperationStepId, linked }) {
    return service.setJobOperationToolStepLink(ctx, {
      operationId,
      toolId,
      jobOperationStepId,
      linked
    });
  }
});

const saveMethodInput = z.object({
  sourceId: z.string(),
  targetId: z.string(),
  parts: methodPartsInput.optional()
});

/**
 * Save a job's method onto an item's make method (Save Method).
 *
 * @remarks
 * Overwrites make method `targetId` with job `sourceId`'s root method, the
 * parts `parts` names. Needs Edit on the page of the item's type, since it
 * rewrites the item's bill of material and process, and Edit on Jobs. The
 * target takes it only while a commit could change it: a Draft version, not
 * waiting on its release, outside a locked change notice and the release
 * control. Each sub-assembly is saved to a Draft of its item: its newest one
 * a commit could change, else a new one copied from its Active version. No
 * Active version changes.
 *
 * @mcp destructive
 */
export const upsertMakeMethodFromJob = defineServiceFn({
  input: saveMethodInput,
  permission: itemRule("Edit", { id: "targetId", from: "makeMethod" }),
  async run(ctx, input) {
    const lacking = ctx.lacks(Permissions.Production.Jobs.Edit);
    if (lacking) return lacking;
    const refusal = await saveMethodRefusal(ctx, input.targetId);
    if (refusal) return refusal;
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromJob(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { ...input, companyId: ctx.company.id, userId: ctx.auditUserId }
      )
    );
  }
});

/**
 * Save a job's sub-assembly method onto an item's make method.
 *
 * @remarks
 * Overwrites make method `targetId` with job make method `sourceId`, the
 * parts `parts` names. Needs Edit on the page of the item's type and on Jobs,
 * is refused where `upsertMakeMethodFromJob` is, and saves sub-assemblies as
 * it does.
 *
 * @mcp destructive
 */
export const upsertMakeMethodFromJobMethod = defineServiceFn({
  input: saveMethodInput,
  permission: itemRule("Edit", { id: "targetId", from: "makeMethod" }),
  async run(ctx, input) {
    const lacking = ctx.lacks(Permissions.Production.Jobs.Edit);
    if (lacking) return lacking;
    const refusal = await saveMethodRefusal(ctx, input.targetId);
    if (refusal) return refusal;
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromJobMethod(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        { ...input, companyId: ctx.company.id, userId: ctx.auditUserId }
      )
    );
  }
});

/**
 * Create a procedure, optionally copying another procedure's content, steps and parameters.
 *
 * @remarks
 * Creates procedure `name` at `version`. With `copyFromId`, the new procedure
 * also takes that procedure's content, steps and parameters.
 *
 * @param processId - The process the procedure is for.
 * @param copyFromId - A procedure to copy the content, steps and parameters
 * from.
 *
 * @mcp
 */
export const createProcedure = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    version: z.number().min(0),
    processId: z.string().optional(),
    content: optionalTiptapDoc,
    copyFromId: z.string().optional()
  }),
  permission: Permissions.Production.Procedures.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertProcedure(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change a procedure's name, version, process or content.
 *
 * @remarks
 * Changes the procedure with `id`.
 *
 * @mcp
 */
export const updateProcedure = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      version: z.number().min(0),
      processId: z.string().optional(),
      content: optionalTiptapDoc,
      copyFromId: z.string().optional(),
      id: z.string().describe("The id of the record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Procedures.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertProcedure(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a step to a procedure.
 *
 * @param procedureId - The procedure the step belongs to.
 * @param unitOfMeasureCode - The unit of a Measurement step.
 * @param minValue - The lowest accepted value of a Measurement step.
 * @param maxValue - The highest accepted value of a Measurement step.
 * @param listValues - The choices of a List step.
 * @param sortOrder - The step's position among the procedure's steps.
 *
 * @mcp
 */
export const createProcedureStep = defineServiceFn({
  input: z.looseObject({
    procedureId: z.string().min(1),
    name: z.string().min(1),
    description: optionalTiptapDoc,
    type: z.enum([
      "Task",
      "Value",
      "Measurement",
      "Checkbox",
      "Timestamp",
      "Person",
      "List",
      "File",
      "Inspection"
    ]),
    unitOfMeasureCode: z.string().optional(),
    minValue: z.number().min(0).optional(),
    maxValue: z.number().min(0).optional(),
    listValues: z.array(z.string()).optional(),
    ...stepResultSpecFields,
    sortOrder: z.number().min(0).optional()
  }),
  permission: Permissions.Production.Procedures.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertProcedureStep(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change a procedure step's name, description, type or limits.
 *
 * @remarks
 * Changes the step with `id`.
 *
 * @mcp
 */
export const updateProcedureStep = defineServiceFn({
  input: z
    .looseObject({
      procedureId: z.string().min(1),
      name: z.string().min(1),
      description: optionalTiptapDoc,
      type: z.enum([
        "Task",
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Inspection"
      ]),
      unitOfMeasureCode: z.string().optional(),
      minValue: z.number().min(0).optional(),
      maxValue: z.number().min(0).optional(),
      listValues: z.array(z.string()).optional(),
      ...stepResultSpecFields,
      sortOrder: z.number().min(0).optional(),
      id: z.string().describe("The id of the record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Procedures.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertProcedureStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a key and value parameter to a procedure.
 *
 * @param procedureId - The procedure the parameter belongs to.
 *
 * @mcp
 */
export const createProcedureParameter = defineServiceFn({
  input: z.looseObject({
    procedureId: z.string().min(1),
    key: z.string().min(1),
    value: z.string().min(1)
  }),
  permission: Permissions.Production.Procedures.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertProcedureParameter(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change a procedure parameter's key or value.
 *
 * @remarks
 * Changes the parameter with `id`: its key and value.
 *
 * @mcp
 */
export const updateProcedureParameter = defineServiceFn({
  input: z
    .looseObject({
      procedureId: z.string().min(1),
      key: z.string().min(1),
      value: z.string().min(1),
      id: z.string().describe("The id of the record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Procedures.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertProcedureParameter(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a pause reason
 *
 * @remarks
 * A reason an operator can give when they pause a timer.
 *
 * @mcp
 */
export const createPauseReason = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Production.PauseReasons.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPauseReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Update a pause reason
 *
 * @mcp
 */
export const updatePauseReason = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    name: z.string().min(1),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Production.PauseReasons.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPauseReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a scrap reason that operators can pick when they record scrap.
 *
 * @mcp
 */
export const createScrapReason = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional()
  }),
  permission: Permissions.Production.ScrapReasons.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertScrapReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a scrap reason's name or custom fields.
 *
 * @remarks
 * Changes the scrap reason with `id`. Fails as not applied when no scrap reason
 * has that id or the caller cannot change it.
 *
 * @mcp
 */
export const updateScrapReason = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The id of the record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.ScrapReasons.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertScrapReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * List the people assignments at a location on a date.
 *
 * @param date - The day (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getPeopleAssignments = defineServiceFn({
  input: z.looseObject({ locationId: z.string(), date: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeopleAssignments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the people marked absent on a date.
 *
 * @param date - The day (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getPeopleAbsences = defineServiceFn({
  input: z.looseObject({ date: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeopleAbsences(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.date
      )
    );
  }
});

/**
 * List the people assignments at a location between two dates, in date order.
 *
 * @param startDate - First day (YYYY-MM-DD).
 * @param endDate - Last day (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getPeopleAssignmentsRange = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    startDate: z.string(),
    endDate: z.string()
  }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeopleAssignmentsRange(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the people marked absent between two dates.
 *
 * @param startDate - First day (YYYY-MM-DD).
 * @param endDate - Last day (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getPeopleAbsencesRange = defineServiceFn({
  input: z.looseObject({ startDate: z.string(), endDate: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeopleAbsencesRange(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the open operations of released jobs at a location, with their times and quantities.
 *
 * @remarks
 * Draft, Planned, Completed, Cancelled and Closed jobs are left out, and so are
 * Done or Canceled operations and operations with no work center. `started`
 * says whether any production event exists for the operation.
 *
 * @param startDate - Keep operations due from this date (YYYY-MM-DD). Null
 * reads overdue work back to the earliest open operation.
 * @param endDate - Keep operations due up to this date (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getPeopleCapacityOperations = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    startDate: z.string().nullable(),
    endDate: z.string()
  }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeopleCapacityOperations(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the shifts linked to work centers as workCenterId and shiftId pairs.
 *
 * @mcp read
 */
export const getWorkCenterShifts = defineServiceFn({
  input: z.looseObject({ workCenterIds: z.array(z.string()) }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCenterShifts(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.workCenterIds
      )
    );
  }
});

/**
 * List the work center capacity reservations that overlap a time window.
 *
 * @remarks
 * Placeholders and reservations of Cancelled, Completed or Closed jobs are left
 * out.
 *
 * @param startAt - Start of the window (ISO timestamp).
 * @param endAt - End of the window (ISO timestamp).
 *
 * @mcp read
 */
export const getWorkCenterReservationsRange = defineServiceFn({
  input: z.looseObject({ startAt: z.string(), endAt: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCenterReservationsRange(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the employees at a location: id, name and avatar.
 *
 * @mcp read
 */
export const getLocationEmployees = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLocationEmployees(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * List the abilities that gate the work centers at a location, as work center and ability pairs.
 *
 * @mcp read
 */
export const getWorkCenterRequiredAbilities = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCenterRequiredAbilities(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * List every employee's abilities with their expiry dates and the process each is for.
 *
 * @mcp read
 */
export const getActiveEmployeeAbilities = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Production.ResourcePlanning.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getActiveEmployeeAbilities(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Tell the scheduler that one of its inputs changed, so it plans again.
 *
 * @remarks
 * Sends the message to the scheduler. Fails as `unavailable` when it cannot be
 * sent.
 *
 * @param kind - What changed: `ability`, `shift`, `employee-shift`,
 * `work-center`, `location`, `reorder` or `people`.
 * @param reason - Why the scheduler is told.
 * @param entityId - The record that changed, when one did.
 *
 * @mcp
 */
export const notifyScheduleInputsChanged = defineServiceFn({
  input: z.looseObject({
    kind: z.enum([
      "ability",
      "shift",
      "employee-shift",
      "work-center",
      "location",
      "reorder",
      "people"
    ]),
    reason: z.string(),
    entityId: z.string().optional()
  }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, input) {
    const sent = await service.notifyScheduleInputsChanged(
      ctx.company.id,
      input.kind,
      input.reason,
      input.entityId
    );
    if (!sent)
      return new UnavailableError({ message: "The scheduler was not told" });
  }
});

/**
 * Count the open operations on batchable processes that are not in a batch yet.
 *
 * @remarks
 * Open means Todo, Ready or Waiting, on a job that is not Completed, Closed or
 * Cancelled.
 *
 * @mcp read
 */
export const getUnbatchedBatchableOperationCount = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Production.Jobs.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getUnbatchedBatchableOperationCount(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List operation batches, newest first, with their process and work center.
 *
 * @param search - Keep only batches whose readable id contains this text.
 *
 * @mcp read
 */
export const getJobOperationBatches = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getJobOperationBatches(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get each batch's member count, total quantity and shared work center name, by batch id.
 *
 * @param batchIds - The batches to count.
 *
 * @mcp read
 */
export const getJobOperationBatchMemberStats = defineServiceFn({
  input: z.looseObject({ batchIds: z.array(z.string()) }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationBatchMemberStats(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.batchIds).build()
      )
    );
  }
});

/**
 * List the member operations of batches, by batch id, with their job and item.
 *
 * @param batchIds - The batches whose members to list.
 *
 * @mcp read
 */
export const getJobOperationBatchMembers = defineServiceFn({
  input: z.looseObject({ batchIds: z.array(z.string()) }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationBatchMembers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.batchIds).build()
      )
    );
  }
});

/**
 * List the Available lots that a batch's member operations produced.
 *
 * @mcp read
 */
export const getBatchOutputLots = defineServiceFn({
  input: z.looseObject({ batchId: z.string() }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBatchOutputLots(
        ctx.asCaller.supabase,
        input.batchId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a batch with its process, work center and location, and its member operations sorted by job and item.
 *
 * @mcp read
 */
export const getJobOperationBatchWithMembers = defineServiceFn({
  input: z.looseObject({ batchId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationBatchWithMembers(
        ctx.asCaller.supabase,
        input.batchId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a batch's production events, oldest first.
 *
 * @remarks
 * While the batch is Active these are its live aggregate run. After it
 * completes they are the per-member slices.
 *
 * @mcp read
 */
export const getJobOperationBatchEvents = defineServiceFn({
  input: z.looseObject({ batchId: z.string() }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJobOperationBatchEvents(
        ctx.asCaller.supabase,
        input.batchId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the operations that can be added to a batch of a process at a location.
 *
 * @mcp read
 */
export const getBatchableOperations = defineServiceFn({
  input: z.looseObject({ locationId: z.string(), processId: z.string() }),
  permission: Permissions.Production.Batches.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBatchableOperations(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the active processes that can be batched, with their batch type and batch rules.
 *
 * @mcp read
 */
export const getBatchableProcesses = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getBatchableProcesses(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get an assembly instruction with its model's name, files and conversion status.
 *
 * @mcp read
 */
export const getAssemblyInstruction = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstruction(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List assembly instructions, one row per instruction showing its latest version, newest first.
 *
 * @param search - Keep only instructions whose name contains this text.
 * @param status - Keep only instructions in this status.
 * @param itemId - Keep only instructions for this item.
 * @param limit - Rows per page. Left out, the read is not paged.
 * @param offset - Rows to skip, for the next page. With only `limit`, the read
 * starts at 0.
 *
 * @mcp read
 */
export const getAssemblyInstructions = defineServiceFn({
  input: z.looseObject({
    search: z.string().optional(),
    status: z.enum(["Draft", "Published", "Archived"]).optional(),
    itemId: z.string().optional(),
    limit: z.number().optional(),
    offset: z.number().optional()
  }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getAssemblyInstructions(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List an item's assembly instructions as id, name, version and status, most recently updated first.
 *
 * @mcp read
 */
export const getAssemblyInstructionsForItem = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionsForItem(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List an assembly instruction's steps in sort order.
 *
 * @mcp read
 */
export const getAssemblyInstructionSteps = defineServiceFn({
  input: z.looseObject({ assemblyInstructionId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionSteps(
        ctx.asCaller.supabase,
        input.assemblyInstructionId
      )
    );
  }
});

/**
 * Create an assembly instruction for a model, or rename and re-link one.
 *
 * @remarks
 * Without `id` it creates an instruction for the model `modelUploadId`. With
 * `id` it changes that instruction's name and item; `modelUploadId` is not
 * changed. On an update, an `itemId` that is left out or null clears the item.
 *
 * @param id - The instruction to change. Leave out to create one.
 * @param modelUploadId - The model the steps are authored against. Not changed
 * on an update.
 * @param itemId - The item the instruction is for. On an update, left out or
 * null clears it.
 *
 * @mcp
 */
export const upsertAssemblyInstruction = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    name: z.string(),
    modelUploadId: z.string(),
    itemId: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstruction(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Set an assembly instruction's status to Draft, Published or Archived.
 *
 * @remarks
 * Refused when the instruction's status cannot change to the new one. Setting
 * Published stamps the published date. To publish a version and archive the
 * Published one, use `activateAssemblyInstructionVersion`.
 *
 * @param data - An object with the new `status`.
 *
 * @mcp
 */
export const updateAssemblyInstructionStatus = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    data: z.looseObject({ status: z.enum(["Draft", "Published", "Archived"]) })
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAssemblyInstructionStatus(
        ctx.asCaller.supabase,
        input.id,
        payload(ctx, input.data).forUpdate()
      )
    );
  }
});

/**
 * List the versions of an assembly instruction, newest first, as id, name, version and status.
 *
 * @param id - Any version of the instruction.
 * @param rootInstructionId - The version group's root, when known. Null or left
 * out means this version is the root.
 *
 * @mcp read
 */
export const getAssemblyInstructionVersions = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    rootInstructionId: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionVersions(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Create a new Draft version of an assembly instruction as a copy of an existing one.
 *
 * @remarks
 * Copies every step with its materials, slides and tools. The new version is
 * the highest version plus one. A copy that fails partway leaves a Draft that
 * can be deleted.
 *
 * @param copyFromId - The instruction version to copy.
 *
 * @mcp
 */
export const copyAssemblyInstructionAsVersion = defineServiceFn({
  input: z.looseObject({ copyFromId: z.string() }),
  permission: Permissions.Production.Assemblies.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.copyAssemblyInstructionAsVersion(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Publish a version of an assembly instruction and archive the version that was Published.
 *
 * @remarks
 * In-flight work moves to the published version: only job operations that are
 * not Done or Canceled, on jobs that are not Completed, Closed or Cancelled.
 * Method operations are not changed.
 *
 * @mcp
 */
export const activateAssemblyInstructionVersion = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.activateAssemblyInstructionVersion(ctx.asCaller.supabase, {
        id: input.id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        // The system handle the operations' repoint and re-sync run on.
        db: ctx.asSystem.pg
      })
    );
  }
});

/**
 * Delete an assembly instruction, with its steps.
 *
 * @remarks
 * The model's cached motion plan is dropped too, unless another instruction is
 * authored against the same model. Fails as not applied when no instruction has
 * that id or the caller cannot change it.
 *
 * @mcp destructive
 */
export const deleteAssemblyInstruction = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyInstruction(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Create or change a step of an assembly instruction.
 *
 * @remarks
 * Without `id` it adds a step to `assemblyInstructionId`, last unless
 * `sortOrder` says otherwise. With `id` it changes that step: fields left out
 * keep their value, except `title`, which is cleared. Sending a `type` clears
 * the fields that do not belong to it: the unit and limits belong to
 * Measurement, `listValues` to List.
 *
 * @param id - The step to change. Leave out to create one.
 * @param assemblyInstructionId - The instruction the step belongs to.
 * @param componentNodeIds - The model components the step installs.
 * @param motion - How the components move into place: `linear`, `L`, `helix`,
 * `path`, `waypoints` or `none`.
 * @param sortOrder - The step's position among the instruction's steps.
 *
 * @mcp
 */
export const upsertAssemblyInstructionStep = defineServiceFn({
  input: z.looseObject({
    title: z.string().nullable().optional(),
    type: z
      .enum([
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Task",
        "Inspection"
      ])
      .optional(),
    description: optionalTiptapDoc,
    required: z.boolean().optional(),
    unitOfMeasureCode: z.string().nullable().optional(),
    minValue: z.number().nullable().optional(),
    maxValue: z.number().nullable().optional(),
    listValues: z.array(z.string()).nullable().optional(),
    ...stepResultSpecFields,
    componentNodeIds: z.array(z.string()).optional(),
    motion: z
      .union([
        z.looseObject({
          type: z.literal("linear"),
          direction: z.tuple([z.number(), z.number(), z.number()]),
          distance: z.number().gt(0)
        }),
        z.looseObject({
          type: z.literal("L"),
          segments: z
            .array(
              z.looseObject({
                direction: z.tuple([z.number(), z.number(), z.number()]),
                distance: z.number().gt(0)
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("helix"),
          axis: z.tuple([z.number(), z.number(), z.number()]),
          origin: z.tuple([z.number(), z.number(), z.number()]),
          pitch: z.number().gt(0),
          turns: z.number().gt(0),
          approach: z.number().min(0)
        }),
        z.looseObject({
          type: z.literal("path"),
          keyframes: z
            .array(
              z.looseObject({
                t: z.number().min(0).max(1),
                position: z.tuple([z.number(), z.number(), z.number()]),
                quaternion: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("waypoints"),
          waypoints: z
            .array(
              z.looseObject({
                offset: z.tuple([z.number(), z.number(), z.number()]),
                rotation: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({ type: z.literal("none") })
      ])
      .optional(),
    camera: z
      .union([
        z.looseObject({
          position: z.tuple([z.number(), z.number(), z.number()]),
          target: z.tuple([z.number(), z.number(), z.number()]),
          fov: z.number().gt(0)
        }),
        z.looseObject({
          source: z.literal("plan"),
          direction: z.tuple([z.number(), z.number(), z.number()])
        })
      ])
      .nullable()
      .optional(),
    fastener: z
      .looseObject({
        spec: z.string().optional(),
        count: z.number().int().gt(0).optional(),
        torqueNm: z.number().gt(0).optional(),
        tool: z.string().optional()
      })
      .nullable()
      .optional(),
    durationSeconds: z.number().nullable().optional(),
    id: z.string().optional(),
    assemblyInstructionId: z.string(),
    sortOrder: z.number().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstructionStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Change a step's motion path or camera pose without touching its other fields.
 *
 * @remarks
 * Fields left out are unchanged. `camera` null clears the camera pose;
 * `orientation` null makes the step keep the previous step's build orientation.
 * The first hand-drawn change to a step's motion keeps the motion it replaces,
 * and `reset` puts it back.
 *
 * @param id - The step to change.
 * @param reset - Put back the motion the step had before its path was first
 * drawn.
 *
 * @mcp
 */
export const updateAssemblyStepMotion = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    motion: z
      .union([
        z.looseObject({
          type: z.literal("linear"),
          direction: z.tuple([z.number(), z.number(), z.number()]),
          distance: z.number().gt(0)
        }),
        z.looseObject({
          type: z.literal("L"),
          segments: z
            .array(
              z.looseObject({
                direction: z.tuple([z.number(), z.number(), z.number()]),
                distance: z.number().gt(0)
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("helix"),
          axis: z.tuple([z.number(), z.number(), z.number()]),
          origin: z.tuple([z.number(), z.number(), z.number()]),
          pitch: z.number().gt(0),
          turns: z.number().gt(0),
          approach: z.number().min(0)
        }),
        z.looseObject({
          type: z.literal("path"),
          keyframes: z
            .array(
              z.looseObject({
                t: z.number().min(0).max(1),
                position: z.tuple([z.number(), z.number(), z.number()]),
                quaternion: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("waypoints"),
          waypoints: z
            .array(
              z.looseObject({
                offset: z.tuple([z.number(), z.number(), z.number()]),
                rotation: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({ type: z.literal("none") })
      ])
      .optional(),
    camera: z
      .union([
        z.looseObject({
          position: z.tuple([z.number(), z.number(), z.number()]),
          target: z.tuple([z.number(), z.number(), z.number()]),
          fov: z.number().gt(0)
        }),
        z.looseObject({
          source: z.literal("plan"),
          direction: z.tuple([z.number(), z.number(), z.number()])
        })
      ])
      .nullable()
      .optional(),
    orientation: z
      .tuple([z.number(), z.number(), z.number(), z.number()])
      .nullable()
      .optional(),
    reset: z.boolean().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAssemblyStepMotion(
        ctx.asSystem.pg,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the model components hidden while a step plays.
 *
 * @remarks
 * Replaces the step's hidden list. The step's own components are taken out of
 * the list and duplicates are dropped.
 *
 * @param id - The step.
 * @param assemblyInstructionId - The instruction the step is on.
 * @param hiddenComponentNodeIds - The components to hide.
 *
 * @mcp
 */
export const updateAssemblyStepHiddenComponents = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    assemblyInstructionId: z.string(),
    hiddenComponentNodeIds: z.array(z.string())
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAssemblyStepHiddenComponents(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Wrap a top-level step in a new sub-assembly, with the step as its first step.
 *
 * @remarks
 * Refused when the step is not found or is already a sub-assembly.
 *
 * @param stepId - The top-level step to wrap.
 *
 * @mcp
 */
export const makeAssemblySubAssembly = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    stepId: z.string()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return await service.makeAssemblySubAssembly(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * Add a step to an assembly instruction, or to one of its sub-assemblies.
 *
 * @remarks
 * The step goes at the end of the instruction, or at the end of the
 * sub-assembly `parentStepId` names (directly before its header). Refused when
 * `parentStepId` is not a sub-assembly of the instruction.
 *
 * @param parentStepId - The sub-assembly header to add the step to. Left out
 * adds it to the top level.
 *
 * @mcp
 */
export const insertAssemblyInstructionStep = defineServiceFn({
  input: z.looseObject({
    title: z.string().nullable().optional(),
    type: z
      .enum([
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Task",
        "Inspection"
      ])
      .optional(),
    description: optionalTiptapDoc,
    required: z.boolean().optional(),
    unitOfMeasureCode: z.string().nullable().optional(),
    minValue: z.number().nullable().optional(),
    maxValue: z.number().nullable().optional(),
    listValues: z.array(z.string()).nullable().optional(),
    componentNodeIds: z.array(z.string()).optional(),
    motion: z
      .union([
        z.looseObject({
          type: z.literal("linear"),
          direction: z.tuple([z.number(), z.number(), z.number()]),
          distance: z.number().gt(0)
        }),
        z.looseObject({
          type: z.literal("L"),
          segments: z
            .array(
              z.looseObject({
                direction: z.tuple([z.number(), z.number(), z.number()]),
                distance: z.number().gt(0)
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("helix"),
          axis: z.tuple([z.number(), z.number(), z.number()]),
          origin: z.tuple([z.number(), z.number(), z.number()]),
          pitch: z.number().gt(0),
          turns: z.number().gt(0),
          approach: z.number().min(0)
        }),
        z.looseObject({
          type: z.literal("path"),
          keyframes: z
            .array(
              z.looseObject({
                t: z.number().min(0).max(1),
                position: z.tuple([z.number(), z.number(), z.number()]),
                quaternion: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({
          type: z.literal("waypoints"),
          waypoints: z
            .array(
              z.looseObject({
                offset: z.tuple([z.number(), z.number(), z.number()]),
                rotation: z.tuple([
                  z.number(),
                  z.number(),
                  z.number(),
                  z.number()
                ])
              })
            )
            .min(2)
        }),
        z.looseObject({ type: z.literal("none") })
      ])
      .optional(),
    camera: z
      .union([
        z.looseObject({
          position: z.tuple([z.number(), z.number(), z.number()]),
          target: z.tuple([z.number(), z.number(), z.number()]),
          fov: z.number().gt(0)
        }),
        z.looseObject({
          source: z.literal("plan"),
          direction: z.tuple([z.number(), z.number(), z.number()])
        })
      ])
      .nullable()
      .optional(),
    fastener: z
      .looseObject({
        spec: z.string().optional(),
        count: z.number().int().gt(0).optional(),
        torqueNm: z.number().gt(0).optional(),
        tool: z.string().optional()
      })
      .nullable()
      .optional(),
    durationSeconds: z.number().nullable().optional(),
    assemblyInstructionId: z.string(),
    parentStepId: z.string().optional()
  }),
  permission: Permissions.Production.Assemblies.Create,
  async run(ctx, input) {
    return await service.insertAssemblyInstructionStep(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().forUpsert()
    );
  }
});

/**
 * Rename a sub-assembly or set the step that uses it.
 *
 * @remarks
 * `usedInStepId` null makes the sub-assembly join the main build. Refused when
 * the result is not a valid step structure.
 *
 * @param headerId - The sub-assembly's header step.
 * @param usedInStepId - The step that uses the sub-assembly. Null makes it join
 * the main build.
 *
 * @mcp
 */
export const updateAssemblySubAssembly = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    headerId: z.string(),
    title: z.string().optional(),
    usedInStepId: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return await service.updateAssemblySubAssembly(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().forUpdate()
    );
  }
});

/**
 * Remove a sub-assembly but keep its steps: they return to the top level in place.
 *
 * @param headerId - The sub-assembly's header step.
 *
 * @mcp destructive
 */
export const ungroupAssemblySubAssembly = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    headerId: z.string()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return await service.ungroupAssemblySubAssembly(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * Delete a sub-assembly together with its steps.
 *
 * @remarks
 * A sub-assembly that was used in one of the deleted steps then joins the main
 * build.
 *
 * @param headerId - The sub-assembly's header step.
 *
 * @mcp destructive
 */
export const deleteAssemblySubAssembly = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    headerId: z.string()
  }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return await service.deleteAssemblySubAssembly(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * Set an assembly instruction step's status to Todo, Review or Done.
 *
 * @remarks
 * Refused when the step's status cannot change to the new one.
 *
 * @param id - The step.
 * @param data - An object with the new `status`.
 *
 * @mcp
 */
export const updateAssemblyInstructionStepStatus = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    data: z.looseObject({ status: z.enum(["Todo", "Review", "Done"]) })
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAssemblyInstructionStepStatus(
        ctx.asCaller.supabase,
        input.id,
        payload(ctx, input.data).forUpdate()
      )
    );
  }
});

/**
 * Set the order of an instruction's steps and move them between sub-assemblies.
 *
 * @remarks
 * Each update gives a step's new position (`sortOrder`) and its sub-assembly
 * (`parentStepId`: null for the top level, left out for no change). Nothing is
 * written unless the result satisfies the sub-assembly rules. Refused when a
 * step is listed twice or is not on the instruction.
 *
 * @param updates - The steps to place: `id`, `sortOrder` and optionally
 * `parentStepId`.
 *
 * @mcp
 */
export const updateAssemblyInstructionStepOrder = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    updates: z.array(
      z.looseObject({
        id: z.string(),
        sortOrder: z.number(),
        parentStepId: z.string().nullable().optional()
      })
    )
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return await service.updateAssemblyInstructionStepOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.assemblyInstructionId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Delete a step of an assembly instruction.
 *
 * @remarks
 * Fails as not applied when no step has that id or the caller cannot change it.
 *
 * @mcp destructive
 */
export const deleteAssemblyInstructionStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyInstructionStep(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * List the slides of the given assembly instruction steps, in sort order.
 *
 * @param stepIds - The steps whose slides to list.
 *
 * @mcp read
 */
export const getAssemblyInstructionStepSlides = defineServiceFn({
  input: z.looseObject({ stepIds: z.array(z.string()) }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionStepSlides(
        ctx.asCaller.supabase,
        payload(ctx, input.stepIds).build()
      )
    );
  }
});

/**
 * Add a slide to an assembly instruction step: an image or a model view, with a caption.
 *
 * @param stepId - The assembly instruction step the slide belongs to.
 * @param annotations - Markers on the slide: each has an `id`, a position (`x`,
 * `y`) and optionally a label, a color and a tool.
 *
 * @mcp
 */
export const createAssemblyInstructionStepSlide = defineServiceFn({
  input: z.looseObject({
    stepId: z.string().min(1),
    imagePath: z.string().optional(),
    modelUploadId: z.string().optional(),
    caption: z.string().optional(),
    sortOrder: z.number().min(0).optional(),
    size: z.enum(["small", "medium", "large"]).optional(),
    annotations: z.array(slideAnnotationValidator).optional(),
    id: z
      .string()
      .describe("Leave out. The new record gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Production.Assemblies.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstructionStepSlide(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change an assembly instruction step slide's image, caption, size or annotations.
 *
 * @remarks
 * Changes the slide with `id`; fields left out keep their value.
 *
 * @param annotations - Markers on the slide: each has an `id`, a position (`x`,
 * `y`) and optionally a label, a color and a tool.
 *
 * @mcp
 */
export const updateAssemblyInstructionStepSlide = defineServiceFn({
  input: z
    .looseObject({
      stepId: z.string().min(1),
      imagePath: z.string().optional(),
      modelUploadId: z.string().optional(),
      caption: z.string().optional(),
      sortOrder: z.number().min(0).optional(),
      size: z.enum(["small", "medium", "large"]).optional(),
      annotations: z.array(slideAnnotationValidator).optional(),
      id: z.string().describe("The id of the record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstructionStepSlide(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a slide from an assembly instruction step.
 *
 * @remarks
 * Fails as not applied when no slide has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteAssemblyInstructionStepSlide = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyInstructionStepSlide(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * List the tools of the given assembly instruction steps, with their items, in sort order.
 *
 * @param stepIds - The steps whose tools to list.
 *
 * @mcp read
 */
export const getAssemblyInstructionStepTools = defineServiceFn({
  input: z.looseObject({ stepIds: z.array(z.string()) }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionStepTools(
        ctx.asCaller.supabase,
        payload(ctx, input.stepIds).build()
      )
    );
  }
});

/**
 * Add a tool to an assembly instruction step, or change one.
 *
 * @remarks
 * Without `id` it adds `itemId` to step `stepId`, last unless `sortOrder` says
 * otherwise, with a quantity of 1 when none is sent. With `id` it changes that
 * tool's item and quantity (1 when none is sent) and, when sent, its position.
 *
 * @param id - The tool row to change. Leave out to add one.
 * @param stepId - The step the tool is used on. Not changed on an update.
 * @param itemId - The tool's item.
 *
 * @mcp
 */
export const upsertAssemblyInstructionStepTool = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    stepId: z.string(),
    itemId: z.string(),
    quantity: z.number().optional(),
    sortOrder: z.number().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstructionStepTool(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Remove a tool from an assembly instruction step.
 *
 * @remarks
 * Fails as not applied when no tool row has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteAssemblyInstructionStepTool = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyInstructionStepTool(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * List the materials of the given assembly instruction steps, with their items, in sort order.
 *
 * @param stepIds - The steps whose materials to list.
 *
 * @mcp read
 */
export const getAssemblyInstructionStepMaterials = defineServiceFn({
  input: z.looseObject({ stepIds: z.array(z.string()) }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyInstructionStepMaterials(
        ctx.asCaller.supabase,
        payload(ctx, input.stepIds).build()
      )
    );
  }
});

/**
 * Add a material to an assembly instruction step, or change one.
 *
 * @remarks
 * Without `id` it adds `itemId` to step `stepId`, last unless `sortOrder` says
 * otherwise. With `id` it changes that material's item and quantity (a quantity
 * that is left out or null clears it) and, when sent, its position.
 *
 * @param id - The material row to change. Leave out to add one.
 * @param stepId - The step the material is used on. Not changed on an update.
 * @param itemId - The material's item.
 *
 * @mcp
 */
export const upsertAssemblyInstructionStepMaterial = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    stepId: z.string(),
    itemId: z.string(),
    quantity: z.number().nullable().optional(),
    sortOrder: z.number().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyInstructionStepMaterial(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Set the order of the materials on an instruction's steps.
 *
 * @param assemblyInstructionId - The instruction the materials' steps belong
 * to.
 * @param updates - The materials to place: each has the material row's `id` and
 * its new `sortOrder`.
 *
 * @mcp
 */
export const updateAssemblyInstructionStepMaterialOrder = defineServiceFn({
  input: z.looseObject({
    assemblyInstructionId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return await service.updateAssemblyInstructionStepMaterialOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.assemblyInstructionId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Remove a material from an assembly instruction step.
 *
 * @remarks
 * Fails as not applied when no material row has that id or the caller cannot
 * change it.
 *
 * @mcp destructive
 */
export const deleteAssemblyInstructionStepMaterial = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyInstructionStepMaterial(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * List a model's assembly units by name: named groups of its components.
 *
 * @param modelUploadId - The model whose units to list.
 *
 * @mcp read
 */
export const getAssemblyUnits = defineServiceFn({
  input: z.looseObject({ modelUploadId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyUnits(ctx.asCaller.supabase, input.modelUploadId)
    );
  }
});

/**
 * Create an assembly unit for a model, or change one.
 *
 * @remarks
 * Without `id` it creates a unit named `name` for the model `modelUploadId`.
 * With `id` it changes that unit's name, components and item; `modelUploadId`
 * is not changed, and an `itemId` that is left out or null clears the item.
 *
 * @param id - The unit to change. Leave out to create one.
 * @param componentNodeIds - The model components in the unit.
 * @param itemId - The item the unit stands for. On an update, left out or null
 * clears it.
 *
 * @mcp
 */
export const upsertAssemblyUnit = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    modelUploadId: z.string(),
    name: z.string(),
    componentNodeIds: z.array(z.string()),
    itemId: z.string().nullable().optional()
  }),
  permission: Permissions.Production.Assemblies.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAssemblyUnit(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Delete an assembly unit: a named group of model components.
 *
 * @remarks
 * Fails as not applied when no unit has that id or the caller cannot change it.
 *
 * @mcp destructive
 */
export const deleteAssemblyUnit = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyUnit(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Get a model's latest motion plan job, in any state.
 *
 * @remarks
 * Returns the job's `id`, `status`, `error`, `planPath` and `createdAt`, or
 * null when the model has no plan job. Use it to tell a plan that is running
 * from one that failed.
 *
 * @param modelUploadId - The model whose plan job to read.
 *
 * @mcp read
 */
export const getLatestAssemblyPlanJob = defineServiceFn({
  input: z.looseObject({ modelUploadId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLatestAssemblyPlanJob(
        ctx.asCaller.supabase,
        input.modelUploadId
      )
    );
  }
});

/**
 * Get the parsed motion plan of a model's latest successful plan.
 *
 * @remarks
 * Returns null when the model has no successful plan, the plan file cannot be
 * read, or its version is older than the current plan version.
 *
 * @param modelUploadId - The model whose plan to read.
 *
 * @mcp read
 */
export const getAssemblyPlanJson = defineServiceFn({
  input: z.looseObject({ modelUploadId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return await service.getAssemblyPlanJson(
      ctx.asCaller.supabase,
      input.modelUploadId
    );
  }
});

/**
 * List the mappings from a model's distinct components (by geometry hash) to bill of material items.
 *
 * @param modelUploadId - The model whose mappings to list.
 *
 * @mcp read
 */
export const getAssemblyComponentMappings = defineServiceFn({
  input: z.looseObject({ modelUploadId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssemblyComponentMappings(
        ctx.asCaller.supabase,
        input.modelUploadId
      )
    );
  }
});

/**
 * Delete a mapping from a model component to a bill of material item.
 *
 * @remarks
 * Fails as not applied when no mapping has that id or the caller cannot change
 * it.
 *
 * @mcp destructive
 */
export const deleteAssemblyComponentMapping = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Production.Assemblies.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAssemblyComponentMapping(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * The engineering bill of materials of a made item, flattened through its Make
 * subassemblies with quantities multiplied per level.
 *
 * @remarks
 * Uses the Active make method, else the first one.
 *
 * @mcp read
 */
export const getFlattenedBomMaterials = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Production.Assemblies.View,
  async run(ctx, input) {
    return await service.getFlattenedBomMaterials(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * Create a signed URL to upload a file to a job.
 *
 * @remarks
 * The first step of a two-step upload. PUT the file's bytes to the returned
 * `signedUrl`, then call `documents_insertUploadedDocument` with the returned
 * `path`, `sourceDocument` set to `Job` and `sourceDocumentId` set to the job's
 * id.
 *
 * @param jobId - The job the file is for.
 * @param name - The file's name.
 *
 * @mcp
 */
export const createJobDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ jobId: z.string(), name: z.string() }),
  permission: Permissions.Production.Jobs.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createJobDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for a job document
 *
 * @remarks
 * A signed link to a file on the job's Files tab, valid for an hour
 * (`expiresIn`, in seconds). The response carries the link, never the file.
 * `name` is the file's name as `production_getJobDocuments` lists it, or the
 * name given to `production_createJobDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that is not
 * there is not found. `production_getJobDocuments` also lists the item's files
 * (`bucket` `parts`) and the sales line's (`opportunity-line`): get those with
 * `items_getItemDocumentDownloadUrl` and
 * `sales_getOpportunityLineDocumentDownloadUrl`.
 *
 * @mcp read
 */
export const getJobDocumentDownloadUrl = defineServiceFn({
  input: z.object({ jobId: z.string().min(1), name: z.string().min(1) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, { jobId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "job",
      entityId: jobId,
      name
    });
  }
});

/**
 * Commit a changeset to a job's method
 *
 * @remarks
 * Applies every change to one level of an open job's method as one revision,
 * or none, with the conflict and refusal rules of `items_commitItemMethod`. Work
 * the floor recorded is refused: an operation with production, a step with
 * results, an issued material.
 *
 * @param jobMakeMethodId - The job make method the changes are on
 * @param baseRevision - The job's method revision the changes were made on
 *
 * @mcp
 */
export const commitJobMethod = defineServiceFn({
  input: methodCommitFieldsValidator.extend({
    jobMakeMethodId: z.string().min(1)
  }),
  permission: Permissions.Production.Jobs.Edit,
  run: (ctx, { jobMakeMethodId, ...input }) =>
    runMethodCommit(ctx, { type: "job", id: jobMakeMethodId }, input)
});

/**
 * List the commits of a job's method
 *
 * @remarks
 * Newest first, without their changes, as `items_getItemMethodCommits`.
 *
 * @param jobMakeMethodId - Any level of the job's method
 * @param before - Return commits older than this revision
 *
 * @mcp read
 */
export const getJobMethodCommits = defineServiceFn({
  input: z.object({
    jobMakeMethodId: z.string().min(1),
    before: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(25)
  }),
  permission: Permissions.Production.Jobs.View,
  run: async (ctx, { jobMakeMethodId, ...page }) =>
    (await getMethodCommits(
      ctx.asSystem.pg,
      { type: "job", id: jobMakeMethodId },
      ctx.company.id,
      page
    )) ?? new NotFoundError({ message: "Method not found" })
});

/**
 * List the open jobs a released method version can upgrade
 *
 * @remarks
 * The open jobs of the version's item that were copied from an older version,
 * or from none, by job method id. Each carries its state (`ready_unstarted`,
 * `ready`, `needs_review`, `no_base`), the number of changes an upgrade
 * applies and the conflicts it cannot apply. `nextAfter` reads the next page.
 *
 * @param makeMethodId - The released (Active) version
 * @param after - Return jobs after this job method id
 *
 * @mcp read
 */
export const getMethodRollout = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    after: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(25)
  }),
  permission: Permissions.Production.Jobs.View,
  run: async (ctx, input) =>
    (await readMethodRollout(ctx.asSystem.pg, ctx.company.id, input)) ??
    new NotFoundError({ message: "That version has no released snapshot" })
});

/**
 * Upgrade jobs' methods to a released version
 *
 * @remarks
 * Queues one upgrade per job and returns at once; `production_getMethodRollout`
 * then shows each job's state. An upgrade merges the version into the job from
 * the version the job was copied from, keeps every row the two share, and
 * commits one `Upgrade` revision. It is refused when the job moved past its
 * `expectedRevision`, or when the job changed what the version changed, unless
 * `keepJobOnConflict` keeps the job's side of each conflict. A job that is not
 * of the version's item is returned in `notFound` and not queued.
 *
 * @param makeMethodId - The released (Active) version
 * @param jobs - Each job, with the job method's revision the rollout showed
 * @param keepJobOnConflict - Keep each job's side of a conflict and upgrade the rest
 *
 * @mcp
 */
export const upgradeJobMethods = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    jobs: z
      .array(
        z.object({
          jobId: z.string().min(1),
          expectedRevision: z.number().int().min(0)
        })
      )
      .min(1)
      .max(100)
      .refine(
        (jobs) => new Set(jobs.map((j) => j.jobId)).size === jobs.length,
        {
          message: "Name each job once"
        }
      ),
    keepJobOnConflict: z.boolean().default(false)
  }),
  permission: Permissions.Production.Jobs.Edit,
  run: (ctx, input) =>
    queueJobMethodUpgrades(ctx.asSystem.pg, {
      ...input,
      userId: ctx.auditUserId,
      companyId: ctx.company.id
    })
});

/**
 * Get one commit of a job's method, with its changes
 *
 * @param jobMakeMethodId - Any level of the job's method
 * @param revision - The commit's revision
 *
 * @mcp read
 */
export const getJobMethodCommit = defineServiceFn({
  input: z.object({
    jobMakeMethodId: z.string().min(1),
    revision: z.number().int().min(1)
  }),
  permission: Permissions.Production.Jobs.View,
  run: async (ctx, { jobMakeMethodId, revision }) =>
    (await getMethodCommit(
      ctx.asSystem.pg,
      { type: "job", id: jobMakeMethodId },
      ctx.company.id,
      revision
    )) ?? new NotFoundError({ message: "Commit not found" })
});

/**
 * Get the records of one job step
 *
 * @mcp read
 */
export const getJobStepRecords = defineServiceFn({
  input: z.object({ stepId: z.string().min(1) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, { stepId }) {
    return unwrap(
      ctx,
      await service.getJobStepRecords(
        ctx.asCaller.supabase,
        ctx.company.id,
        stepId
      )
    );
  }
});

/**
 * Get the messages on a job operation
 *
 * @mcp read
 */
export const getJobOperationNotes = defineServiceFn({
  input: z.object({ jobOperationId: z.string().min(1) }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, { jobOperationId }) {
    return unwrap(
      ctx,
      await service.getJobOperationNotes(
        ctx.asCaller.supabase,
        ctx.company.id,
        jobOperationId
      )
    );
  }
});

/**
 * Post a message on a job operation
 *
 * @mcp
 */
export const createJobOperationNote = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    note: z.string().trim().min(1).max(2000)
  }),
  permission: Permissions.Production.Jobs.View,
  async run(ctx, { jobOperationId, note }) {
    return unwrap(
      ctx,
      await service.insertJobOperationNote(ctx.asCaller.supabase, {
        jobOperationId,
        note,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});
