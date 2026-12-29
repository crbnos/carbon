// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database, WeekStartDay } from "@carbon/database";
// A namespace: this module exports its own `jobStatus` (the enum list).
import { Permissions } from "@carbon/database/access";
import * as lifecycle from "@carbon/database/lifecycle";
import { startOfPlanningWeek } from "@carbon/utils/datetime";
import { groupBy } from "@carbon/utils/object";
import {
  type CalendarDate,
  getDayOfWeek,
  parseDate
} from "@internationalized/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  isIsoDate,
  plannedOrderValidator
} from "~/modules/purchasing/purchasing.models";
import {
  jsonInput,
  methodItemType,
  methodOperationOrders,
  methodType,
  migrationDimensionTagValidator,
  migrationSupportingRefValidator,
  operationTypes,
  procedureStepType,
  standardFactorType,
  stepListValues,
  stepInspectionSpecInput,
  stepKeyInput,
  stepPhotoCapturesInput,
  toTiptapDoc
} from "~/modules/shared/shared.models";
import type {
  ItemOrderStatus,
  JobOrderStatusCategory,
  JobStatus,
  PurchaseOrderStatus
} from "./types";

/**
 * Each KPI names the pages it reads, so the dashboard shows only what the person may see.
 */
export const KPIs = [
  {
    key: "utilization",
    label: "Work Center Utilization",
    emptyMessage: "No work center utilization data within range",
    gate: Permissions.Production.Jobs.View,
    lowerIsBetter: false
  },
  {
    // The change is actual time against estimated time: running over is bad.
    key: "estimatesVsActuals",
    label: "Estimates vs Actuals",
    emptyMessage: "No completed jobs within range",
    gate: Permissions.Production.Jobs.View,
    lowerIsBetter: true
  },
  {
    key: "completionTime",
    label: "Completion Time",
    emptyMessage: "No completed jobs within range",
    gate: Permissions.Production.Jobs.View,
    lowerIsBetter: true
  }
] as const;

export const deadlineTypes = [
  "ASAP",
  "Hard Deadline",
  "Soft Deadline",
  "No Deadline"
] as const;

/**
 * A due date only applies to the two dated deadline types; ASAP / No Deadline
 * ignore it. Single source for both the validators below and the job form UI.
 */
export function deadlineRequiresDueDate(
  deadlineType: string | null | undefined
): boolean {
  return deadlineType === "Hard Deadline" || deadlineType === "Soft Deadline";
}

export const jobStatus = [
  "Draft",
  "Planned",
  "Ready",
  "In Progress",
  "Paused",
  "Completed",
  "Closed",
  "Cancelled",
  "Overdue", // deprecated
  "Due Today" // deprecated
] as const;

export const planningActionType = [
  "Order",
  "Make",
  "Expedite",
  "Defer",
  "Cancel",
  "Increase",
  "Decrease",
  // an overdue open order that is still required: reviewed on the order
  "Overdue",
  "Release",
  // Projects Phase 2b: move stock between owners (common and project stock).
  "Transfer",
  "Borrow"
] as const;

export const planningActionStatus = ["Open", "Dismissed", "Actioned"] as const;

/**
 * The planned order statuses a person may still change: MRP's own (Planned)
 * and the ones a person holds (Firm). A Converted row is the history of its
 * job or PO line, which is where a change goes.
 */
export const PLANNED_ORDER_EDITABLE_STATUSES =
  lifecycle.plannedOrderStatus.states.filter((status) =>
    lifecycle.plannedOrderStatus.is("editable", status)
  );

export function isPlannedOrderEditable(status: string | null | undefined) {
  return (PLANNED_ORDER_EDITABLE_STATUSES as readonly string[]).includes(
    status ?? ""
  );
}

/**
 * Firm or unfirm one planned order. `locationId` is the drawer's location: an
 * order at another location is refused.
 */
export const plannedOrderIdValidator = z.object({
  id: z.string().min(1),
  locationId: z.string().min(1)
});

/**
 * Edit one planned order's quantity or due date. The edit firms the row; a
 * moved due date moves the release date by the same number of days.
 */
export const updatePlannedOrderValidator = z.object({
  id: z.string().min(1),
  locationId: z.string().min(1),
  quantity: z.number().positive().optional(),
  dueDate: z
    .string()
    .refine(isIsoDate, { message: "Enter the due date as YYYY-MM-DD" })
    .optional()
});

// Pure (no lingui / JSX) so the ERP vitest suite can import it directly — the
// models barrel drags the glossary's lingui macros, which vitest does not
// transform (see apps/erp/app/modules/production/ui/Jobs/job-complete-logic.test.ts).
export {
  actionsOfTypes,
  COMMON_SEGMENT_OPTION,
  PLANNING_ACTIONS_COLUMN,
  PLANNING_ASSIGNEE_COLUMN,
  PLANNING_DRAWER_PARAM,
  PLANNING_SEGMENT_COLUMN,
  planningRowKey,
  planningSegmentFilter,
  resolvePlanningActionScope,
  resolvePlanningSegmentScope,
  withPlanningActions
} from "./ui/Planning/planning-action-scope";

/**
 * The job statuses planning may change: Apply on a planning action and the
 * order drawer's inline edits. An allowlist on purpose — a job past Planned is
 * on the floor, finished, closed or cancelled, and is reviewed on the job.
 */
export const PLANNING_EDITABLE_JOB_STATUSES = lifecycle.jobStatus.states.filter(
  (status) => lifecycle.jobStatus.is("planningEditable", status)
);

export function isJobEditableFromPlanning(
  status: Database["public"]["Enums"]["jobStatus"] | null | undefined
): boolean {
  return PLANNING_EDITABLE_JOB_STATUSES.some((editable) => editable === status);
}

/**
 * Whether the order's dates are real `YYYY-MM-DD` days or absent. The order
 * validators take any text, and a date such as an ISO timestamp would make
 * `parseDate` throw, failing the whole batch instead of this one order.
 */
export function planningOrderDatesAreValid(order: {
  startDate?: string | null;
  dueDate?: string | null;
}): boolean {
  return [order.startDate, order.dueDate].every(
    (value) => !value || isIsoDate(value)
  );
}

/** The `errors` line for an order `planningOrderDatesAreValid` refuses. */
export function invalidOrderDateMessage(
  itemReadableId: string,
  count: number
): string {
  return count === 1
    ? `1 order for ${itemReadableId} has an invalid date and was not created.`
    : `${count} orders for ${itemReadableId} have an invalid date and were not created.`;
}

/**
 * The day a suggested job or purchase order starts: its start (order-by)
 * date, else its due date less the lead time, as `insertJob` fills it.
 */
export function planningOrderStart(
  order: { startDate?: string | null; dueDate?: string | null },
  leadTime: number
): string | null {
  if (order.startDate) return order.startDate;
  return order.dueDate
    ? parseDate(order.dueDate).subtract({ days: leadTime }).toString()
    : null;
}

/**
 * Whether the order starts before `today`, the location's `YYYY-MM-DD`.
 * Planning's Make / Order refuses such an order, since nothing can start in
 * the past.
 */
export function planningOrderStartsInPast(
  order: { startDate?: string | null; dueDate?: string | null },
  today: string,
  leadTime: number
): boolean {
  const start = planningOrderStart(order, leadTime);
  // ISO dates order as strings
  return start !== null && start < today;
}

/**
 * Sorts an item's suggested orders by what Make / Order does with each, by
 * their place in `orders`: `invalid` has a date that is not a real day, `past`
 * starts before `today`, and `placeable` is everything else. An order is in
 * exactly one list.
 */
export function classifyPlanningOrders(
  orders: { startDate?: string | null; dueDate?: string | null }[],
  today: string,
  leadTime: number
): { invalid: number[]; past: number[]; placeable: number[] } {
  const result = {
    invalid: [] as number[],
    past: [] as number[],
    placeable: [] as number[]
  };
  orders.forEach((order, index) => {
    if (!planningOrderDatesAreValid(order)) result.invalid.push(index);
    else if (planningOrderStartsInPast(order, today, leadTime))
      result.past.push(index);
    else result.placeable.push(index);
  });
  return result;
}

/** A suggested order planning's Make / Order did not create because it
 *  starts in the past: its item's row and its place in that row's orders. */
export type RefusedPlanningOrder = {
  itemId: string;
  planningSegmentId: string;
  index: number;
};

/** The `errors` line for an item's orders that start in the past. */
function pastStartRefusalMessage(
  itemReadableId: string,
  count: number,
  today: string
): string {
  return count === 1
    ? `1 order for ${itemReadableId} starts before today (${today}) and was not created. Reschedule it from today.`
    : `${count} orders for ${itemReadableId} start before today (${today}) and were not created. Reschedule them from today.`;
}

/** The failure of a Make / Order that placed nothing. */
export function nothingOrderedMessage(
  noun: "jobs" | "orders",
  problems: string[],
  onlyRefusals: boolean
): string {
  const shown = problems.slice(0, 3);
  const more = problems.length - shown.length;
  return onlyRefusals
    ? `No ${noun} were created. ${shown.join(" ")}${more > 0 ? ` And ${more} more.` : ""}`
    : `Failed to process any items. Errors: ${shown.join("; ")}${more > 0 ? ` and ${more} more...` : ""}`;
}

/** One message per item for the orders refused for starting in the past. */
export function pastStartRefusalMessages(
  refused: RefusedPlanningOrder[],
  readableIdOf: (itemId: string) => string,
  today: string
): string[] {
  const countByItem = new Map<string, number>();
  for (const { itemId } of refused) {
    countByItem.set(itemId, (countByItem.get(itemId) ?? 0) + 1);
  }
  return [...countByItem].map(([itemId, count]) =>
    pastStartRefusalMessage(readableIdOf(itemId), count, today)
  );
}

// The one definition lives in @carbon/utils, shared with the OEE sync.
export { isJobLocked, JOB_LOCKED_STATUSES } from "@carbon/utils/job-status";

/** The statuses a job can be deleted in (`deleteJobs`, and every Delete
 *  menu). "Due Today" and "Overdue" are deprecated statuses that old jobs
 *  can still hold. */
export const JOB_DELETABLE_STATUSES = lifecycle.jobStatus.states.filter(
  (status) => lifecycle.jobStatus.is("deletable", status)
);

export function isJobDeletable(status: string | null | undefined): boolean {
  return JOB_DELETABLE_STATUSES.some((allowed) => allowed === status);
}

/** The statuses the jobs table's bulk Release acts on. */
export function isJobBulkReleasable(
  status: string | null | undefined
): boolean {
  return status === "Draft" || status === "Planned";
}

/** Release is the Planned → Active flip of an operation batch. */
export function isBatchReleasable(status: string | null | undefined): boolean {
  return status === "Planned";
}

/** A started batch must be completed, not dissolved; a completed one is
 *  history. */
export function isBatchDissolvable(status: string | null | undefined): boolean {
  return status === "Planned" || status === "Active";
}

export const JOB_LOCKED_MESSAGE =
  "Cannot modify a locked job. Reopen it first.";

/** The statuses a job can be cancelled from. */
export const CANCELLABLE_JOB_STATUSES = lifecycle.jobStatus.states.filter(
  (status) => lifecycle.jobStatus.is("cancellable", status)
);

export const DATE_COLUMN_SENTINELS = [
  "unscheduled",
  "next-week",
  "next-month"
] as const;

export type DateColumnSentinel = (typeof DATE_COLUMN_SENTINELS)[number];

const DATE_COLUMN_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isDateColumnId(value: string): boolean {
  if (!DATE_COLUMN_PATTERN.test(value)) return false;

  try {
    parseDate(value);
    return true;
  } catch {
    return false;
  }
}

export function isDateColumnSentinel(
  value: string
): value is DateColumnSentinel {
  return DATE_COLUMN_SENTINELS.includes(value as DateColumnSentinel);
}

export function isScheduleDateColumnId(value: string): boolean {
  return isDateColumnSentinel(value) || isDateColumnId(value);
}

/**
 * Convert a validated Dates board column to the persisted due date. The
 * sentinel columns intentionally all persist as null; a value outside the
 * canonical board vocabulary returns undefined for callers that need to
 * distinguish invalid input from a valid null due date.
 */
export function getDueDateForColumn(
  columnId: string
): string | null | undefined {
  if (isDateColumnId(columnId)) return columnId;
  if (isDateColumnSentinel(columnId)) return null;
  return undefined;
}

/**
 * A number from the API, or the board's text. Blank text is refused rather
 * than read as 0.
 */
export const schedulePriorityValidator = z
  .union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().refine(Number.isFinite, "Priority must be finite"));

/**
 * A Queued assemblyPlanJob older than this never got picked up by the worker
 * (pickup normally takes seconds) — treat it as dead rather than blocking the
 * UI and re-runs forever. Processing rows are alive regardless of age: large
 * models legitimately plan for many minutes, and the worker's onFailure flips
 * them to Failed.
 */
const ASSEMBLY_PLAN_QUEUED_STALE_MS = 2 * 60 * 1000;
// A Processing row with no live worker behind it (worker crash, or the dev
// Inngest server — which keeps runs in memory — restarting mid-run) would
// otherwise read as "running" forever: the UI spins and the re-run guard
// blocks recovery. The worker's own budget is ~30 min of waiting plus
// retries, so anything past this is an orphan.
const ASSEMBLY_PLAN_PROCESSING_STALE_MS = 45 * 60 * 1000;

/** Whether a motion-planning run is live (drives badges, polling, re-run guards). */
export function isAssemblyPlanRunning(
  job: { status: string; createdAt: string } | null | undefined
): boolean {
  if (!job) return false;
  const age = Date.now() - new Date(job.createdAt).getTime();
  if (job.status === "Processing") {
    return age < ASSEMBLY_PLAN_PROCESSING_STALE_MS;
  }
  return job.status === "Queued" && age < ASSEMBLY_PLAN_QUEUED_STALE_MS;
}

/** Start a motion plan unless the model is still converting or a plan is live. */
export function shouldStartAssemblyPlan(
  processingStatus: string | null | undefined,
  planJob: { status: string; createdAt: string } | null | undefined
): boolean {
  const isConverting =
    processingStatus === "Queued" || processingStatus === "Processing";
  return !isConverting && !isAssemblyPlanRunning(planJob);
}

export const jobOperationStatus = [
  "Todo",
  "Ready",
  "Waiting",
  "In Progress",
  "Paused",
  "Done",
  "Canceled"
] as const;

export const procedureStatus = ["Draft", "Active", "Archived"] as const;

const baseJobValidator = z.object({
  id: zfd.text(z.string().optional()),
  jobId: zfd.text(z.string().optional()),
  itemId: z.string().min(1, { message: "Item is required" }),
  customerId: zfd.text(z.string().optional()),
  dueDate: zfd.text(z.string().optional()),
  deadlineType: z.enum(deadlineTypes, {
    error: "Deadline type is required"
  }),
  locationId: z.string().min(1, { message: "Location is required" }),
  quantity: zfd.numeric(
    z.number().positive({ message: "Quantity must be greater than zero" })
  ),
  scrapQuantity: zfd.numeric(z.number().min(0)),
  startDate: zfd.text(z.string().optional()),
  unitOfMeasureCode: z
    .string()
    .min(1, { message: "Unit of measure is required" }),
  modelUploadId: zfd.text(z.string().optional()),
  configuration: jsonInput(z.record(z.string(), z.any()).nullable().optional()),
  // Make to Asset: the job completes to a fixed asset instead of inventory —
  // either capitalised into a class, or its cost swept onto one asset that is
  // already under construction. At most one is set (DB CHECK, refined below).
  fixedAssetClassId: zfd.text(z.string().optional()),
  fixedAssetId: zfd.text(z.string().optional()),
  // The charge number. With consumeToProject the job's cost goes to the
  // project at completion instead of into inventory (projects Phase 1a).
  projectId: zfd.text(z.string().optional()),
  projectElementId: zfd.text(z.string().optional()),
  consumeToProject: zfd.checkbox(),
  // Receive to project stock: the output enters the stock of the charge
  // number's project (projects Phase 2a). The project must have project
  // stock; the route action checks that (chargeNumberError).
  receiveToProjectStock: zfd.checkbox()
});

export const bulkJobValidator = z
  .object({
    itemId: z.string().min(1, { message: "Item is required" }),
    totalQuantity: zfd.numeric(
      z
        .number()
        .positive({ message: "Total quantity must be greater than zero" })
    ),
    quantityPerJob: zfd.numeric(
      z
        .number()
        .positive({ message: "Quantity per job must be greater than zero" })
    ),
    scrapQuantityPerJob: zfd.numeric(z.number().min(0)),
    unitOfMeasureCode: z
      .string()
      .min(1, { message: "Unit of measure is required" }),
    deadlineType: z.enum(deadlineTypes, {
      error: "Deadline type is required"
    }),
    dueDateOfFirstJob: zfd.text(z.string().optional()),
    dueDateOfLastJob: zfd.text(z.string().optional()),
    locationId: z.string().min(1, { message: "Location is required" }),
    customerId: zfd.text(z.string().optional()),
    modelUploadId: zfd.text(z.string().optional()),
    configuration: jsonInput(
      z.record(z.string(), z.any()).nullable().optional()
    )
  })
  .refine(
    (data) => {
      if (data.dueDateOfFirstJob && data.dueDateOfLastJob) {
        return data.dueDateOfFirstJob <= data.dueDateOfLastJob;
      }
      return true;
    },
    {
      message: "Due date of first job must be before due date of last job",
      path: ["dueDateOfLastJob"]
    }
  )
  .refine(
    (data) => {
      if (deadlineRequiresDueDate(data.deadlineType)) {
        return !!data.dueDateOfFirstJob;
      }
      return true;
    },
    {
      message: "Due date of first job is required for hard and soft deadlines",
      path: ["dueDateOfFirstJob"]
    }
  )
  .refine(
    (data) => {
      if (deadlineRequiresDueDate(data.deadlineType)) {
        return !!data.dueDateOfLastJob;
      }
      return true;
    },
    {
      message: "Due date of last job is required for hard and soft deadlines",
      path: ["dueDateOfLastJob"]
    }
  );

export const jobValidator = baseJobValidator
  .refine(
    (data) => {
      if (deadlineRequiresDueDate(data.deadlineType) && !data.dueDate) {
        return false;
      }
      return true;
    },
    {
      message: "Due date is required",
      path: ["dueDate"]
    }
  )
  .refine((data) => !(data.fixedAssetClassId && data.fixedAssetId), {
    message:
      "A job completes to a fixed-asset class or to one asset under construction, not both",
    path: ["fixedAssetId"]
  })
  .refine((data) => !data.consumeToProject || !!data.projectId, {
    message: "Pick a charge number to consume the job to a project",
    path: ["consumeToProject"]
  })
  .refine(
    (data) =>
      !data.consumeToProject || !(data.fixedAssetClassId || data.fixedAssetId),
    {
      message: "A job completes to a project or to a fixed asset, not both",
      path: ["consumeToProject"]
    }
  )
  .refine((data) => !data.receiveToProjectStock || !!data.projectId, {
    message: "Pick a charge number to receive the job into project stock",
    path: ["receiveToProjectStock"]
  })
  .refine((data) => !(data.receiveToProjectStock && data.consumeToProject), {
    message:
      "A job consumes to its project or receives into its stock, not both",
    path: ["receiveToProjectStock"]
  })
  .refine(
    (data) =>
      !data.receiveToProjectStock ||
      !(data.fixedAssetClassId || data.fixedAssetId),
    {
      message: "A job completes to project stock or to a fixed asset, not both",
      path: ["receiveToProjectStock"]
    }
  );

/**
 * The job form field a `createJob` / `updateJobDetails` refusal belongs on:
 * a refused charge number (`validation`, from `chargeNumberError`) on the
 * Charge Number picker, a budget Block (`conflict`) on the quantity. Any other
 * refusal has no field. `rule` (the item) is handled by the routes.
 */
export function jobFormRefusalField(
  category: string | undefined
): string | null {
  if (category === "validation") return "projectId__projectElementId";
  if (category === "conflict") return "quantity";
  return null;
}

/**
 * The Make to Asset item rule, the same one `complete_job_to_inventory`
 * enforces at completion. A job that targets a class makes new assets, each a
 * fleet unit that rental, return to inventory and capitalization follow by its
 * serial, so the item must be serialized. A job attached to an asset under
 * construction makes no new unit, so an unserialized item is fine there as a
 * single unit. Returns the refusal, or null when the job may go ahead.
 */
export function makeToAssetItemError(job: {
  fixedAssetClassId?: string | null;
  fixedAssetId?: string | null;
  itemTrackingType?: string | null;
  quantity?: number | null;
}): string | null {
  if (job.itemTrackingType === "Serial") return null;
  if (job.fixedAssetClassId) {
    return "A job that completes to a fixed asset class needs a serialized item";
  }
  if (job.fixedAssetId && Number(job.quantity ?? 0) > 1) {
    return "Make to Asset needs a serialized item or a quantity of one";
  }
  return null;
}

/** Why a Make to Asset job cannot be released, or null: the item rule, then
 *  a sales order line (a sale, not a capitalisation). */
export function makeToAssetReleaseError(job: {
  fixedAssetClassId?: string | null;
  fixedAssetId?: string | null;
  salesOrderLineId?: string | null;
  itemTrackingType?: string | null;
  quantity?: number | null;
}): string | null {
  if (!job.fixedAssetClassId && !job.fixedAssetId) return null;
  return (
    makeToAssetItemError(job) ??
    (job.salesOrderLineId
      ? "A job linked to a sales order line cannot complete to a fixed asset"
      : null)
  );
}

export const leftoverAction = ["ship", "receive", "split", "discard"] as const;
export type LeftoverAction = (typeof leftoverAction)[number];

export const jobCompleteValidator = z.object({
  expectedReceiptPreview: zfd.text(z.string().optional()),
  expectedUnitIds: zfd.json(z.array(z.string()).optional()),
  quantityComplete: zfd.numeric(z.number().min(0)),
  salesOrderId: zfd.text(z.string().optional()),
  salesOrderLineId: zfd.text(z.string().optional()),
  locationId: zfd.text(z.string().optional()),
  storageUnitId: zfd.text(z.string().optional()),
  // Leftover handling fields - for when quantityComplete > job.quantity
  leftoverAction: zfd.text(z.enum(leftoverAction).optional()),
  leftoverShipQuantity: zfd.numeric(z.number().min(0).optional()),
  leftoverReceiveQuantity: zfd.numeric(z.number().min(0).optional())
});

export const salesOrderToJobValidator = baseJobValidator
  .extend({
    quoteId: zfd.text(z.string().optional()),
    quoteLineId: zfd.text(z.string().optional()),
    salesOrderId: zfd.text(z.string()),
    salesOrderLineId: zfd.text(z.string())
  })
  .refine((data) => !data.consumeToProject, {
    message:
      "A job for a sales order line ships to the customer and cannot consume to a project",
    path: ["consumeToProject"]
  })
  .refine((data) => !data.receiveToProjectStock, {
    message:
      "A job for a sales order line ships from unassigned stock and cannot receive into project stock",
    path: ["receiveToProjectStock"]
  })
  .refine(
    (data) => {
      if (deadlineRequiresDueDate(data.deadlineType) && !data.dueDate) {
        return false;
      }
      return true;
    },
    {
      message: "Due date is required",
      path: ["dueDate"]
    }
  );

export const baseJobOperationValidator = z.object({
  id: z.string().min(1, { message: "Operation ID is required" }),
  jobMakeMethodId: z
    .string()
    .min(1, { message: "Quote Make Method is required" }),
  order: zfd.numeric(z.number().min(0)),
  operationOrder: z.enum(methodOperationOrders, {
    error: "Operation order is required"
  }),
  operationType: z.enum(operationTypes, {
    error: "Operation type is required"
  }),
  processId: z.string().min(1, { message: "Process is required" }),
  procedureId: zfd.text(z.string().optional()),
  assemblyInstructionId: zfd.text(z.string().optional()),
  inspectionDocumentId: zfd.text(z.string().optional()),
  description: zfd.text(
    z.string().min(0, { message: "Description is required" })
  ),
  setupUnit: z
    .enum(standardFactorType, {
      error: "Setup unit is required"
    })
    .optional(),
  setupTime: zfd.numeric(z.number().min(0).optional()),
  laborUnit: z
    .enum(standardFactorType, {
      error: "Labor unit is required"
    })
    .optional(),
  laborTime: zfd.numeric(z.number().min(0).optional()),
  machineUnit: z
    .enum(standardFactorType, {
      error: "Machine unit is required"
    })
    .optional(),
  machineTime: zfd.numeric(z.number().min(0).optional()),
  machineRate: zfd.numeric(z.number().min(0).optional()),
  overheadRate: zfd.numeric(z.number().min(0).optional()),
  laborRate: zfd.numeric(z.number().min(0).optional()),
  operationSupplierProcessId: zfd.text(z.string().optional()),
  operationMinimumCost: zfd.numeric(z.number().min(0).optional()),
  operationUnitCost: zfd.numeric(z.number().min(0).optional()),
  operationLeadTime: zfd.numeric(z.number().min(0).optional())
});

export const jobOperationValidator = baseJobOperationValidator
  .merge(
    z.object({
      workCenterId: zfd.text(z.string().optional())
    })
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationMinimumCost);
      }
      return true;
    },
    {
      message: "Minimum is required",
      path: ["operationMinimumCost"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationUnitCost);
      }
      return true;
    },
    {
      message: "Unit cost is required",
      path: ["operationUnitCost"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationLeadTime);
      }
      return true;
    },
    {
      message: "Lead time is required",
      path: ["operationLeadTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return !!data.setupUnit;
      }
      return true;
    },
    {
      message: "Setup unit is required",
      path: ["setupUnit"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return !!data.laborUnit;
      }
      return true;
    },
    {
      message: "Labor unit is required",
      path: ["laborUnit"]
    }
  )
  .refine(
    (data) => {
      // Machine only applies to Process operations — Assembly and Inspection
      // are setup + labor work.
      if (data.operationType === "Process") {
        return !!data.machineUnit;
      }
      return true;
    },
    {
      message: "Machine unit is required",
      path: ["machineUnit"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.setupTime);
      }
      return true;
    },
    {
      message: "Setup time is required",
      path: ["setupTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.laborTime);
      }
      return true;
    },
    {
      message: "Labor time is required",
      path: ["laborTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Process") {
        return Number.isFinite(data.machineTime);
      }
      return true;
    },
    {
      message: "Machine time is required",
      path: ["machineTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Process") {
        return Number.isFinite(data.machineRate);
      }
      return true;
    },
    {
      message: "Machine rate is required",
      path: ["machineRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.overheadRate);
      }
      return true;
    },
    {
      message: "Overhead rate is required",
      path: ["overheadRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.laborRate);
      }
      return true;
    },
    {
      message: "Labor rate is required",
      path: ["laborRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Inspection") {
        return !!data.inspectionDocumentId;
      }
      return true;
    },
    {
      message: "Inspection Plan is required",
      path: ["inspectionDocumentId"]
    }
  );

export const jobOperationValidatorForReleasedJob = baseJobOperationValidator
  .merge(
    z.object({
      workCenterId: zfd.text(z.string().optional())
    })
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return !!data.workCenterId;
      }
      return true;
    },
    {
      message: "Work center is required",
      path: ["workCenterId"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationMinimumCost);
      }
      return true;
    },
    {
      message: "Minimum is required",
      path: ["operationMinimumCost"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationUnitCost);
      }
      return true;
    },
    {
      message: "Unit cost is required",
      path: ["operationUnitCost"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return Number.isFinite(data.operationLeadTime);
      }
      return true;
    },
    {
      message: "Lead time is required",
      path: ["operationLeadTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Outside Processing") {
        return !!data.operationSupplierProcessId;
      }
      return true;
    },
    {
      message: "Supplier is required",
      path: ["operationSupplierProcessId"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return !!data.setupUnit;
      }
      return true;
    },
    {
      message: "Setup unit is required",
      path: ["setupUnit"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return !!data.laborUnit;
      }
      return true;
    },
    {
      message: "Labor unit is required",
      path: ["laborUnit"]
    }
  )
  .refine(
    (data) => {
      // Machine only applies to Process operations — Assembly and Inspection
      // are setup + labor work.
      if (data.operationType === "Process") {
        return !!data.machineUnit;
      }
      return true;
    },
    {
      message: "Machine unit is required",
      path: ["machineUnit"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.setupTime);
      }
      return true;
    },
    {
      message: "Setup time is required",
      path: ["setupTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.laborTime);
      }
      return true;
    },
    {
      message: "Labor time is required",
      path: ["laborTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Process") {
        return Number.isFinite(data.machineTime);
      }
      return true;
    },
    {
      message: "Machine time is required",
      path: ["machineTime"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Process") {
        return Number.isFinite(data.machineRate);
      }
      return true;
    },
    {
      message: "Machine rate is required",
      path: ["machineRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.overheadRate);
      }
      return true;
    },
    {
      message: "Overhead rate is required",
      path: ["overheadRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType !== "Outside Processing") {
        return Number.isFinite(data.laborRate);
      }
      return true;
    },
    {
      message: "Labor rate is required",
      path: ["laborRate"]
    }
  )
  .refine(
    (data) => {
      if (data.operationType === "Inspection") {
        return !!data.inspectionDocumentId;
      }
      return true;
    },
    {
      message: "Inspection Plan is required",
      path: ["inspectionDocumentId"]
    }
  );

const baseMaterialValidator = z.object({
  id: z.string().min(1, { message: "Material ID is required" }),
  description: z.string().min(1, { message: "Description is required" }),
  jobMakeMethodId: z.string().min(1, { message: "Make method is required" }),
  itemType: z.enum(methodItemType, {
    error: "Item type is required"
  }),
  methodType: z.enum(methodType, {
    error: "Method type is required"
  }),
  itemId: z.string().min(1, { message: "Item is required" }),
  kit: zfd.text(z.string().optional()).transform((value) => value === "true"),
  order: zfd.numeric(z.number().min(0)),
  quantity: zfd.numeric(z.number().min(0)),
  requiresBatchTracking: zfd.text(
    z.string().transform((val) => val === "true")
  ),
  requiresSerialTracking: zfd.text(
    z.string().transform((val) => val === "true")
  ),
  unitCost: zfd.numeric(z.number().min(0)),
  unitOfMeasureCode: z
    .string()
    .min(1, { message: "Unit of Measure is required" }),
  storageUnitId: zfd.text(z.string().optional())
});

export const jobMaterialValidator = baseMaterialValidator
  .extend({
    jobOperationId: zfd.text(z.string().optional())
    // Per-step assignment (part ↔ step) is many-to-many: the route reads
    // formData.getAll("jobOperationStepIds") and writes jobMaterialStep rows.
  })
  .refine(
    (data) => {
      if (data.itemType === "Part") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Part ID is required",
      path: ["itemId"]
    }
  )
  .refine(
    (data) => {
      if (data.itemType === "Material") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Material ID is required",
      path: ["itemId"]
    }
  )
  .refine(
    (data) => {
      if (data.itemType === "Consumable") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Consumable ID is required",
      path: ["itemId"]
    }
  );

export const jobMaterialValidatorForReleasedJob = baseMaterialValidator
  .extend({
    jobOperationId: z.string().min(1, { message: "Operation is required" })
    // Per-step assignment (part ↔ step) is many-to-many: the route reads
    // formData.getAll("jobOperationStepIds") and writes jobMaterialStep rows.
  })
  .refine(
    (data) => {
      if (data.itemType === "Part") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Part ID is required",
      path: ["itemId"]
    }
  )
  .refine(
    (data) => {
      if (data.itemType === "Material") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Material ID is required",
      path: ["itemId"]
    }
  )
  .refine(
    (data) => {
      if (data.itemType === "Consumable") {
        return !!data.itemId;
      }
      return true;
    },
    {
      message: "Consumable ID is required",
      path: ["itemId"]
    }
  );

export const getJobMethodValidator = z.object({
  sourceId: z.string().min(1, { message: "Source ID is required" }),
  targetId: z.string().min(1, { message: "Please select a source method" }),
  versionId: zfd.text(z.string().optional()),
  billOfMaterial: zfd.checkbox(),
  billOfProcess: zfd.checkbox(),
  parameters: zfd.checkbox(),
  tools: zfd.checkbox(),
  steps: zfd.checkbox(),
  workInstructions: zfd.checkbox()
});

// export const getJobMaterialMethodValidator = z.object({
//   jobMaterialId: z.string().min(1, { message: "Quote Material is required" }),
//   itemId: z.string().min(1, { message: "Please select a source method" }),
// });

export const procedureValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  version: zfd.numeric(z.number().min(0)),
  processId: zfd.text(z.string().optional()),
  content: zfd.text(z.string().optional()),
  copyFromId: zfd.text(z.string().optional())
});

export const procedureStepValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    procedureId: z.string().min(1, { message: "Procedure is required" }),
    name: z.string().trim().min(1, { message: "Name is required" }),
    description: zfd.text(z.string().optional()),
    type: z.enum(procedureStepType, {
      error: "Type is required"
    }),
    unitOfMeasureCode: zfd.text(z.string().optional()),
    minValue: zfd.numeric(z.number().min(0).optional()),
    maxValue: zfd.numeric(z.number().min(0).optional()),
    listValues: stepListValues,
    photoCaptures: stepPhotoCapturesInput,
    inspectionSpec: stepInspectionSpecInput,
    key: stepKeyInput,
    sortOrder: zfd.numeric(z.number().min(0).optional())
  })
  .refine(
    (data) => {
      if (data.type === "Measurement") {
        return !!data.unitOfMeasureCode;
      }
      return true;
    },
    {
      message: "Unit of measure is required",
      path: ["unitOfMeasureCode"]
    }
  )
  .refine(
    (data) => {
      if (data.type === "List") {
        return !!data.listValues && data.listValues.length > 0;
      }
      return true;
    },
    {
      message: "List options are required",
      path: ["listValues"]
    }
  )
  .refine(
    (data) => {
      if (data.minValue != null && data.maxValue != null) {
        return data.maxValue >= data.minValue;
      }
      return true;
    },
    {
      message: "Maximum value must be greater than or equal to minimum value",
      path: ["maxValue"]
    }
  );

export const procedureParameterValidator = z.object({
  id: zfd.text(z.string().optional()),
  procedureId: z.string().min(1, { message: "Procedure is required" }),
  key: z.string().min(1, { message: "Key is required" }),
  value: z.string().min(1, { message: "Value is required" })
});

export const procedureSyncValidator = z.object({
  operationId: z.string().min(1, { message: "Operation is required" }),
  procedureId: z.string().min(1, { message: "Procedure is required" })
});

export const productionEventValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    jobOperationId: z.string().min(1, { message: "Operation is required" }),
    type: z.enum(["Labor", "Machine", "Setup"], {
      error: "Event type is required"
    }),
    employeeId: zfd.text(z.string().optional()),
    workCenterId: zfd.text(z.string().optional()),
    startTime: z.string().min(1, { message: "Start time is required" }),
    endTime: zfd.text(z.string().optional()),
    notes: zfd.text(z.string().optional()),
    pauseReasonId: zfd.text(z.string().optional())
  })
  .refine(
    (data) => {
      if (data.endTime) {
        return new Date(data.startTime) < new Date(data.endTime);
      }
      return true;
    },
    {
      message: "Start time must be before end time",
      path: ["endTime"]
    }
  );

export const assignMachineTimeValidator = z.object({
  intent: z.literal("assign"),
  jobOperationId: z.string().min(1, { message: "Operation is required" })
});

export const dismissMachineTimeValidator = z.object({
  intent: z.literal("dismiss")
});

export const productionOrderValidator = z.object({
  startDate: zfd.text(z.string().nullable()),
  dueDate: zfd.text(z.string().nullable()),
  periodId: z.string().min(1, { message: "Period is required" }),
  quantity: zfd.numeric(
    z.number().positive({ message: "Quantity must be greater than zero" })
  ),
  existingId: zfd.text(z.string().optional()),
  existingQuantity: zfd.numeric(z.number().optional()),
  existingReadableId: zfd.text(z.string().optional()),
  existingStatus: zfd.text(z.enum(jobStatus).optional()),
  isASAP: z.boolean().optional(),
  // The Make action this suggestion came from, which Make settles
  planningActionId: zfd.text(z.string().optional()),
  // The planned order this suggestion stands for, which Make converts
  plannedOrderId: zfd.text(z.string().optional()),
  // Reorder-policy attribution, copied from the Make action (absent on a job
  // the planner added): the chart's order popover explains the suggestion
  // from it, as it does for a purchase order.
  policyName: plannedOrderValidator.shape.policyName,
  reason: plannedOrderValidator.shape.reason,
  triggerValues: plannedOrderValidator.shape.triggerValues
});

export type ProductionOrder = z.infer<typeof productionOrderValidator>;

export const productionQuantityValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    jobOperationId: z.string().min(1, { message: "Operation is required" }),
    type: z.enum(["Rework", "Scrap", "Production"], {
      error: "Quantity type is required"
    }),
    scrapReasonId: zfd.text(z.string().optional()),
    notes: zfd.text(z.string().optional()),
    createdBy: zfd.text(z.string().optional()),
    quantity: zfd.numeric(z.number().min(0))
  })
  .refine((data) => data.type !== "Scrap" || !!data.scrapReasonId, {
    message: "Scrap reason is required",
    path: ["scrapReasonId"]
  });

/** Who corrects a production quantity; the server and the menu read this one literal. */
export const productionQuantityEditGate = Permissions.Production.Jobs.Edit;

export const scheduleOperationUpdateValidator = z.object({
  id: z.string().min(1, { message: "ID is required" }),
  columnId: z.string().min(1, { message: "Column is required" }),
  priority: schedulePriorityValidator
});

/** A drop that renumbers several cards of one column, sent as one request. */
export const scheduleOperationReorderValidator = z.object({
  columnId: z.string().min(1, { message: "Column is required" }),
  updates: z
    .array(
      z.object({
        id: z.string().min(1),
        priority: z.number().refine(Number.isFinite, "Priority must be finite")
      })
    )
    .min(1)
    .max(1000)
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, {
      message: "Each operation may appear once"
    })
});

export const scheduleJobUpdateValidator = z.object({
  id: z.string().min(1, { message: "ID is required" }),
  locationId: z.string().trim().min(1, { message: "Location is required" }),
  columnId: z
    .string()
    .min(1, { message: "Column is required" })
    .refine(isScheduleDateColumnId, { message: "Invalid date column" }),
  priority: schedulePriorityValidator
});

/**
 * Job operation batching — group N job operations on one batchable process into
 * one run. No maximum batch size (product decision).
 */
export const jobOperationBatchStatus = [
  "Planned",
  "Active",
  "Completing",
  "Completed"
] as const;

export const createJobOperationBatchValidator = z.object({
  locationId: z.string().min(1, { message: "Location is required" }),
  workCenterId: zfd.text(z.string().optional()),
  notes: zfd.text(z.string().optional()),
  // Create & Release: insert the batch already on the floor ('Active', shown
  // as "Released"); unchecked creates it 'Planned' — planner-only, not
  // dispatched to MES until released.
  release: zfd.checkbox(),
  // repeatable so a single submitted id still coerces to an array (RVF/zfd)
  jobOperationIds: zfd.repeatable(
    z
      .array(z.string().min(1))
      .min(1, { message: "Select at least one operation" })
  ),
  // Output lot identity is planned here, never typed on the floor. The
  // batch-operations server fn enforces the rules (one item to merge, unique
  // numbers when split); these only carry the planner's choice through.
  mergeOutput: zfd.checkbox(),
  outputLotNumber: zfd.text(z.string().trim().optional()),
  // JSON-encoded [{ jobOperationId, lotNumber }] — FormData has no nesting.
  lotNumbers: z.preprocess(
    (value) => {
      if (typeof value !== "string" || value === "") return undefined;
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    },
    z
      .array(
        z.object({
          jobOperationId: z.string().min(1),
          lotNumber: z.string().trim().min(1)
        })
      )
      .optional()
  )
});

export const updateJobOperationBatchValidator = z.object({
  batchId: z.string().min(1, { message: "Batch is required" }),
  intent: z.enum([
    "add",
    "remove",
    "update",
    "dissolve",
    "release",
    "unrelease"
  ]),
  // repeatable so a single submitted id still coerces to an array (RVF/zfd)
  jobOperationIds: zfd.repeatableOfType(z.string().min(1)).optional(),
  workCenterId: zfd.text(z.string().optional())
});

export const scrapReasonValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" })
});

export const pauseReasonValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" })
});

export const demandProjectionValidator = z.object({
  itemId: z.string().min(1, { message: "Item is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  // The start date (YYYY-MM-DD) of each week column, in order: a Sunday, or a
  // Monday when the company's planning weeks start on Monday.
  weekStarts: z.array(z.string()).optional(),
  ...Object.fromEntries(
    Array.from({ length: 52 }, (_, i) => [
      `week${i}`,
      zfd.numeric(z.number().min(0).optional())
    ])
  )
});

/** The form's values: `z.infer` drops the `week{i}` keys the spread adds. */
type DemandProjectionFormValues = z.infer<typeof demandProjectionValidator> &
  Partial<Record<`week${number}`, number>>;

/**
 * The weeks of the demand projection form as the projection operations take
 * them: each week column's start date and quantity, an empty cell as 0.
 */
export function demandProjectionWeeks(data: DemandProjectionFormValues) {
  return (data.weekStarts ?? []).map((weekStart, i) => ({
    weekStart,
    quantity: data[`week${i}`] ?? 0
  }));
}

export type DemandProjectionRow = {
  itemId: string;
  locationId: string;
  periodId: string;
  weekStart: string;
  forecastQuantity: number;
  companyId: string;
  createdBy: string;
  updatedBy: string;
};

/** The weeks a demand forecast form shows, from this week on. */
const DEMAND_PROJECTION_WEEKS = 52;

/**
 * The first day and the number of the weeks the demand forecast forms show.
 * The new form counts its weeks from the company's today, the edit form from
 * the location's: the weeks start at the earlier of the two, with one week
 * more when the two days are in different planning weeks.
 */
export function demandProjectionFormSpan(
  companyToday: CalendarDate,
  locationToday: CalendarDate,
  weekStartDay: WeekStartDay
): { from: CalendarDate; weeks: number } {
  const sameWeek =
    startOfPlanningWeek(companyToday, weekStartDay).compare(
      startOfPlanningWeek(locationToday, weekStartDay)
    ) === 0;
  return {
    from:
      companyToday.compare(locationToday) <= 0 ? companyToday : locationToday,
    weeks: DEMAND_PROJECTION_WEEKS + (sameWeek ? 0 : 1)
  };
}

/**
 * The demand projection rows for the weeks sent, each week named by its start
 * date among `formWeeks`, the weeks the forecast forms show. The week before
 * the first one is skipped, not written: a form left open over a week
 * boundary still shows it, and its other weeks must save. Any other week
 * outside them is refused, and so is a week sent twice.
 */
export function demandProjectionRows(
  formWeeks: { id: string; startDate: string }[],
  input: {
    itemId: string;
    locationId: string;
    weeks: { weekStart: string; quantity: number }[];
  },
  author: { companyId: string; userId: string }
): { rows: DemandProjectionRow[] } | { refusal: string } {
  const periodIdByStart: Record<string, string> = Object.fromEntries(
    formWeeks.map((week) => [week.startDate, week.id])
  );
  const isFormWeek = (weekStart: string) =>
    Object.hasOwn(periodIdByStart, weekStart);
  const passedWeek = formWeeks[0]
    ? parseDate(formWeeks[0].startDate).subtract({ weeks: 1 }).toString()
    : null;
  const outside = input.weeks
    .map((week) => week.weekStart)
    .filter((weekStart) => !isFormWeek(weekStart) && weekStart !== passedWeek);
  if (outside.length > 0) {
    const first = formWeeks[0]?.startDate;
    const last = formWeeks[formWeeks.length - 1]?.startDate;
    // The form weeks all start on the company's planning week start day.
    const startDay =
      first && getDayOfWeek(parseDate(first), "en-GB") === 0
        ? "Monday"
        : "Sunday";
    // A form opened before the start day changed sends every week outside.
    const named =
      outside.length > 3
        ? `${outside.slice(0, 3).join(", ")} and ${outside.length - 3} more are not`
        : `${outside.join(", ")} ${outside.length === 1 ? "is not one" : "are not"}`;
    return {
      refusal: `A week starts on a ${startDay} from ${first} to ${last}: ${named}`
    };
  }
  const repeated = Object.entries(
    groupBy(input.weeks, (week) => week.weekStart)
  )
    .filter(([, sent]) => sent.length > 1)
    .map(([weekStart]) => weekStart);
  if (repeated.length > 0) {
    return { refusal: `Each week is sent once: ${repeated.join(", ")}` };
  }
  return {
    rows: input.weeks
      .filter((week) => isFormWeek(week.weekStart))
      .map((week) => ({
        itemId: input.itemId,
        locationId: input.locationId,
        periodId: periodIdByStart[week.weekStart],
        weekStart: week.weekStart,
        forecastQuantity: week.quantity,
        companyId: author.companyId,
        createdBy: author.userId,
        updatedBy: author.userId
      }))
  };
}

// --- Assembly Instructions ---------------------------------------------

export const assemblyInstructionStatuses = [
  "Draft",
  "Published",
  "Archived"
] as const;

export const planConfidences = ["high", "low", "manual"] as const;

export const assemblyStepStatuses = ["Todo", "Review", "Done"] as const;

const vector3 = z.tuple([z.number(), z.number(), z.number()]);
const quaternion = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const unitQuaternion = quaternion.refine(
  ([x, y, z, w]) => Math.abs(Math.hypot(x, y, z, w) - 1) < 1e-3,
  { message: "Rotation must be a unit quaternion" }
);

function isSeatWaypoint(
  waypoint: { offset: number[]; rotation: number[] } | undefined
): boolean {
  if (!waypoint) return false;
  const [ox = 0, oy = 0, oz = 0] = waypoint.offset;
  const w = waypoint.rotation[3] ?? 0;
  return Math.hypot(ox, oy, oz) < 1e-3 && Math.abs(Math.abs(w) - 1) < 1e-6;
}

/** Mirrors `Motion` in `packages/viewer/src/types.ts` — keep them in sync. */
export const motionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("linear"),
    direction: vector3,
    distance: z.number().positive()
  }),
  z.object({
    type: z.literal("L"),
    // 2+ segments: the tier-3 escape planner emits up to 3 (e.g. slide out
    // of a blind slot, lift, exit); the viewer interpolates any count
    segments: z
      .array(
        z.object({
          direction: vector3,
          distance: z.number().positive()
        })
      )
      .min(2)
  }),
  z.object({
    type: z.literal("helix"),
    axis: vector3,
    origin: vector3,
    pitch: z.number().positive(),
    turns: z.number().positive(),
    approach: z.number().nonnegative()
  }),
  z.object({
    type: z.literal("path"),
    keyframes: z
      .array(
        z.object({
          t: z.number().min(0).max(1),
          position: vector3,
          quaternion
        })
      )
      .min(2)
  }),
  // Editor-drawn path; poses are relative to the seated pose.
  z.object({
    type: z.literal("waypoints"),
    waypoints: z
      .array(z.object({ offset: vector3, rotation: unitQuaternion }))
      .min(2)
      .refine((waypoints) => isSeatWaypoint(waypoints[waypoints.length - 1]), {
        message: "The last waypoint must be the seated pose"
      })
  }),
  z.object({ type: z.literal("none") })
]);

/**
 * A step camera is either a manual "Set view" pose (applied verbatim) or a
 * planner-baked view-direction hint (mesh-precise sight lines; the viewer
 * derives target/distance/frustum fit live at the real viewport aspect).
 */
export const cameraSchema = z.union([
  z.object({
    position: vector3,
    target: vector3,
    fov: z.number().positive()
  }),
  z.object({
    source: z.literal("plan"),
    direction: vector3
  })
]);

/**
 * A step's build orientation: a unit quaternion turning the model frame into
 * the bench frame. Mirrors `AssemblyStep.orientation` in `@carbon/viewer`.
 */
export const orientationSchema = unitQuaternion;

export const fastenerSchema = z.object({
  spec: z.string().optional(),
  count: z.number().int().positive().optional(),
  torqueNm: z.number().positive().optional(),
  tool: z.string().optional()
});

/**
 * Planner flags persisted on assemblyInstructionStep.warnings (jsonb).
 * `flagged` marks steps whose parts have no proven collision-free path —
 * the viewer fades them in at the seated pose instead of animating a
 * fabricated motion. `blockedBy` records the obstructing nodeIds from
 * plan.json so the editor can name the blockers.
 */
export const stepPlanWarningsSchema = z.object({
  flagged: z.boolean().optional(),
  blockedBy: z.array(z.string()).optional(),
  /**
   * A part in this step will tip once placed (its center of mass falls outside
   * the support polygon of the parts below it) — likely needs a fixture or a
   * second hand. Diagnostic only; never blocks generation or playback.
   */
  needsSupport: z.boolean().optional(),
  /**
   * The motion the step had before the author first drew a path (the
   * planner's, or `none`). Present = the path is hand-drawn, which also
   * overrides `flagged` (`hasCustomMotion` / `isPlanFlagged` in
   * `@carbon/viewer/steps`); Reset puts it back. A re-plan rewrites `warnings`,
   * so it clears this together with the drawn path it replaces.
   */
  plannedMotion: z.unknown().optional()
});

export const assemblyInstructionValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  modelUploadId: z.string().min(1, { message: "Model is required" }),
  itemId: zfd.text(z.string().optional())
});

/**
 * Assembly → BOP sync: which operation receives the instruction's steps. "method"
 * targets the item's (Draft) make-method operation; "job" targets a live job's
 * operation directly.
 */
export const syncAssemblyToBopValidator = z.object({
  operationId: z.string().min(1, { message: "Operation is required" })
});

export type AssemblyModelState =
  | "converted" // GLB + graph artifacts exist — ready for the viewer
  | "processing" // conversion job is queued or running
  | "failed" // last conversion failed — retriable
  | "convertible" // STEP file present but never converted (lazy conversion)
  | "none"; // no model, or a format the geometry service can't convert

export function getAssemblyModelState(
  model: {
    modelPath: string | null;
    processingStatus: Database["public"]["Enums"]["modelProcessingStatus"];
    glbPath: string | null;
    graphPath: string | null;
  } | null
): AssemblyModelState {
  if (!model) return "none";
  if (
    model.processingStatus === "Success" &&
    model.glbPath &&
    model.graphPath
  ) {
    return "converted";
  }
  // The retained raw is compacted in place after upload (`x.step` ->
  // `x.xbf.zst`, legacy `x.step.zst`), so peel the `.zst` wrapper before the
  // extension check. Both STEP and its BinXCAF (`.xbf`) compacted form are
  // convertible — the assembler content-sniffs and loads either through the
  // same OCCT walk, yielding identical nodeIds.
  const base = (model.modelPath ?? "").toLowerCase().replace(/\.zst$/, "");
  const isStep = [".step", ".stp", ".xbf"].some((ext) => base.endsWith(ext));
  if (!isStep) return "none";
  if (
    model.processingStatus === "Queued" ||
    model.processingStatus === "Processing"
  ) {
    return "processing";
  }
  if (model.processingStatus === "Failed") return "failed";
  return "convertible";
}

/**
 * Creating an instruction starts from a made item; the instruction name and
 * model are derived server-side (the name from the item, the model from the
 * item's CAD files, converted lazily if needed). An explicit modelUploadId
 * (e.g. from the part details page) takes precedence.
 */
export const assemblyInstructionFromItemValidator = z.object({
  id: zfd.text(z.string().optional()),
  itemId: z.string().min(1, { message: "Item is required" }),
  modelUploadId: zfd.text(z.string().optional())
});

export const assemblyInstructionStatusValidator = z.object({
  status: z.enum(assemblyInstructionStatuses)
});

/**
 * Spin a new editable Draft version as a perfect copy of an existing instruction.
 */
export const assemblyInstructionVersionValidator = z.object({
  copyFromId: z.string().min(1, { message: "Source instruction is required" })
});

/**
 * Optional tiptap-doc transform: same coercion as the shared
 * operationStepValidator description, but optional because "Add Step" posts
 * only assemblyInstructionId + motion. Returns `any` for the same reason —
 * the doc is consumed both as a DB Json value and as editor JSONContent.
 */
const optionalTiptapDescription = zfd
  .text(z.string().optional())
  .transform((val): any =>
    val === undefined || val === "" ? undefined : toTiptapDoc(val)
  );

const assemblyInstructionStepFields = z.object({
  id: zfd.text(z.string().optional()),
  assemblyInstructionId: z.string().min(1),
  title: zfd.text(z.string().optional()),
  // Typed-step fields mirror jobOperationStep so steps can eventually be
  // copied into job operations
  type: zfd.text(z.enum(procedureStepType).optional()),
  description: optionalTiptapDescription,
  required: zfd.checkbox(),
  unitOfMeasureCode: zfd.text(z.string().optional()),
  minValue: zfd.numeric(z.number().min(0).optional()),
  maxValue: zfd.numeric(z.number().min(0).optional()),
  listValues: stepListValues,
  photoCaptures: stepPhotoCapturesInput,
  inspectionSpec: stepInspectionSpecInput,
  key: stepKeyInput,
  componentNodeIds: jsonInput(z.array(z.string()).optional()),
  motion: jsonInput(motionSchema.optional()),
  camera: jsonInput(cameraSchema.nullable().optional()),
  fastener: jsonInput(fastenerSchema.nullable().optional()),
  durationSeconds: zfd.numeric(z.number().positive().optional())
});

function refineAssemblyInstructionStep(
  data: z.infer<typeof assemblyInstructionStepFields>,
  ctx: z.RefinementCtx
) {
  if (data.type === "Measurement" && !data.unitOfMeasureCode) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["unitOfMeasureCode"],
      message: "Unit of measure is required"
    });
  }
  if (
    data.type === "List" &&
    !(Array.isArray(data.listValues) && data.listValues.length > 0)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["listValues"],
      message: "List options are required"
    });
  }
  if (
    data.minValue != null &&
    data.maxValue != null &&
    data.maxValue < data.minValue
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxValue"],
      message: "Maximum value must be greater than or equal to minimum value"
    });
  }
}

export const assemblyInstructionStepValidator =
  assemblyInstructionStepFields.superRefine(refineAssemblyInstructionStep);

/** A new step; `parentStepId` adds it at the end of that sub-assembly. */
export const assemblyInstructionStepNewValidator = assemblyInstructionStepFields
  .extend({ parentStepId: zfd.text(z.string().optional()) })
  .superRefine(refineAssemblyInstructionStep);

/**
 * Partial update for a step's viewer-authored motion path and/or camera pose,
 * saved directly from the 3D editor (drag autosave, "Set view" button) without
 * round-tripping the whole step form. `camera: null` clears it (auto-frame).
 */
export const assemblyInstructionStepMotionValidator = z.object({
  motion: jsonInput(motionSchema.optional()),
  // Put back the motion the step had before the author first drew a path.
  reset: zfd.checkbox(),
  camera: jsonInput(cameraSchema.nullable().optional()),
  // The build's orientation from this step on; `null` = same as the step before.
  orientation: jsonInput(orientationSchema.nullable().optional())
});

/**
 * Partial update for a step's assigned components, saved directly from the
 * Details panel's Add/remove controls without round-tripping the whole step
 * form. An empty array is valid — a process-only step with no components.
 */
export const assemblyInstructionStepComponentsValidator = z.object({
  componentNodeIds: jsonInput(z.array(z.string()))
});

export const assemblyInstructionStepHiddenComponentsValidator = z.object({
  hiddenComponentNodeIds: jsonInput(z.array(z.string()))
});

export const assemblySubAssemblyNewValidator = z.object({
  stepId: z.string().min(1)
});

/** Empty `usedInStepId` = the sub-assembly joins the main build. */
export const assemblySubAssemblyUpdateValidator = z.object({
  title: zfd.text(z.string().optional()),
  usedInStepId: zfd.text(z.string().optional())
});

export const assemblyStepComponentsReassignValidator = z
  .object({
    // Absent for "remove" (unassign from every step); required otherwise.
    targetStepId: z.string().optional(),
    componentNodeIds: jsonInput(z.array(z.string()).min(1)),
    mode: z.enum(["move", "duplicate", "remove"])
  })
  .refine((v) => v.mode === "remove" || !!v.targetStepId, {
    message: "A target step is required",
    path: ["targetStepId"]
  });

export const assemblyInstructionStepStatusValidator = z.object({
  status: z.enum(assemblyStepStatuses)
});

export const assemblyInstructionStepOrderValidator = z.object({
  updates: z
    .array(
      z.object({
        id: z.string().min(1),
        sortOrder: z.number()
      })
    )
    .min(1)
});

/**
 * Bill-of-material parts consumed at a step. Stores itemId (not a
 * methodMaterial FK) so associations survive make-method re-versioning; the
 * UI picker is limited to items on the instruction item's make-method BOM.
 */
export const assemblyStepMaterialValidator = z.object({
  id: zfd.text(z.string().optional()),
  stepId: z.string().min(1),
  itemId: z.string().min(1, { message: "Item is required" }),
  quantity: zfd.numeric(z.number().min(0).optional()),
  sortOrder: zfd.numeric(z.number().min(0).optional())
});

/**
 * Tools used at a step. itemId is a tool-type item — the same target
 * jobOperationTool.toolId references, so the BOP sync maps rows 1:1.
 */
export const assemblyStepToolValidator = z.object({
  id: zfd.text(z.string().optional()),
  stepId: z.string().min(1),
  itemId: z.string().min(1, { message: "Tool is required" }),
  quantity: zfd.numeric(z.number().int().positive().optional()),
  sortOrder: zfd.numeric(z.number().min(0).optional())
});

/**
 * An assembly unit: model leaf nodes the planner treats as one rigid body — a
 * user override on the automatic BOM-driven derivation. Scoped to the model
 * upload so it survives instruction delete/recreate (like component mappings).
 */
export const assemblyUnitValidator = z.object({
  id: zfd.text(z.string().optional()),
  modelUploadId: z.string().min(1),
  name: z.string().trim().min(1, { message: "Name is required" }),
  componentNodeIds: jsonInput(z.array(z.string()).min(1)),
  itemId: zfd.text(z.string().optional())
});

export const peopleAssignmentValidator = z.object({
  id: zfd.text(z.string().optional()),
  workCenterId: z.string().min(1, { message: "Work center is required" }),
  employeeId: z.string().min(1, { message: "Employee is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  date: z.string().min(1, { message: "Date is required" }), // YYYY-MM-DD
  shiftId: zfd.text(z.string().optional()),
  note: zfd.text(z.string().optional()),
  // set when assigning a partial-day remainder; absent = whole shift
  hours: zfd.numeric(z.number().gt(0).max(24).optional())
});

/**
 * Rows an unassign removed, sent back verbatim to undo it. Same ids, so a
 * retried undo is a no-op rather than a duplicate.
 */
export const peopleRestoreValidator = z.object({
  rows: zfd.json(
    z
      .array(
        z.object({
          id: z.string().min(1),
          workCenterId: z.string().min(1),
          employeeId: z.string().min(1),
          locationId: z.string().min(1),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          shiftId: z.string().min(1).nullable(),
          hours: z.coerce.number().gt(0).max(24).nullable(),
          note: z.string().nullable(),
          overtimeHours: z.coerce.number().min(0).max(24)
        })
      )
      .min(1)
      // a week at one station, with room for split shifts
      .max(62)
  )
});

export const peopleAbsenceValidator = z.object({
  id: zfd.text(z.string().optional()),
  employeeId: z.string().min(1, { message: "Employee is required" }),
  date: z.string().min(1, { message: "Date is required" }),
  shiftId: zfd.text(z.string().optional()),
  note: zfd.text(z.string().optional())
});

export const copyPeopleBoardValidator = z.object({
  locationId: z.string().min(1),
  fromDate: z.string().min(1),
  toDate: z.string().min(1),
  shiftId: zfd.text(z.string().optional())
});

export const peopleWeekAssignValidator = z.object({
  locationId: z.string().min(1),
  employeeId: z.string().min(1, { message: "Employee is required" }),
  workCenterId: z.string().min(1, { message: "Work center is required" }),
  weekStart: z.string().min(1), // Monday, YYYY-MM-DD
  shiftId: zfd.text(z.string().optional())
});

export const peopleWeekUnassignValidator = z.object({
  employeeId: z.string().min(1, { message: "Employee is required" }),
  workCenterId: z.string().min(1, { message: "Work center is required" }),
  weekStart: z.string().min(1),
  shiftId: zfd.text(z.string().optional())
});

export const peopleWeekMoveValidator = z.object({
  employeeId: z.string().min(1, { message: "Employee is required" }),
  fromWorkCenterId: z.string().min(1),
  workCenterId: z.string().min(1, { message: "Work center is required" }),
  weekStart: z.string().min(1),
  shiftId: zfd.text(z.string().optional())
});

export const copyPeopleWeekValidator = z.object({
  locationId: z.string().min(1),
  fromWeekStart: z.string().min(1), // Monday, YYYY-MM-DD
  toWeekStart: z.string().min(1),
  shiftId: zfd.text(z.string().optional())
});

export const peopleAbsenceRangeValidator = z
  .object({
    employeeId: z.string().min(1, { message: "Employee is required" }),
    fromDate: z.string().min(1, { message: "Start date is required" }),
    toDate: z.string().min(1, { message: "End date is required" }),
    shiftId: zfd.text(z.string().optional()),
    note: zfd.text(z.string().optional())
  })
  .refine((value) => value.toDate >= value.fromDate, {
    message: "End date must be on or after the start date",
    path: ["toDate"]
  })
  .refine(
    (value) =>
      new Date(`${value.toDate}T00:00:00Z`).getTime() -
        new Date(`${value.fromDate}T00:00:00Z`).getTime() <=
      62 * 24 * 3_600_000,
    { message: "Range is limited to 62 days", path: ["toDate"] }
  );

export const peopleMoveValidator = z.object({
  id: z.string().min(1, { message: "Assignment is required" }),
  workCenterId: z.string().min(1, { message: "Work center is required" })
});

/**
 * The matrix's drag: one assignment to another person and/or day, same station
 */
export const peopleMoveCellValidator = z.object({
  id: z.string().min(1, { message: "Assignment is required" }),
  employeeId: z.string().min(1, { message: "Employee is required" }),
  date: z.string().min(1, { message: "Date is required" })
});

/**
 * One atomic edit of a person's whole day: the given rows become the day's
 * assignments (update/insert/delete reconciliation in one transaction)
 */
export const peopleDayValidator = z.object({
  employeeId: z.string().min(1, { message: "Employee is required" }),
  locationId: z.string().min(1),
  date: z.string().min(1),
  shiftId: zfd.text(z.string().optional()),
  // day-scoped note: written to every row of the person's day
  note: zfd.text(z.string().optional()),
  // day-scoped overtime: a longer DAY, not extra hours per station
  overtimeHours: zfd.numeric(z.number().min(0).max(16)),
  rows: jsonInput(
    z
      .array(
        z.object({
          workCenterId: z.string().min(1),
          hours: z.number().gt(0).max(24).nullable()
        })
      )
      .max(20)
  )
});

/** Absent hours = back to the whole shift (stored as null) */
export const peopleHoursValidator = z.object({
  id: z.string().min(1, { message: "Assignment is required" }),
  hours: zfd.numeric(z.number().gt(0).max(24).optional())
});

export const peopleOvertimeBulkValidator = z
  .object({
    locationId: z.string().min(1),
    date: z.string().min(1),
    /** inclusive end of the range; omitted = the single `date` only */
    toDate: zfd.text(z.string().optional()),
    hours: zfd.numeric(z.number().min(0).max(16)),
    departmentId: zfd.text(z.string().optional()),
    shiftId: zfd.text(z.string().optional())
  })
  .refine((value) => !value.toDate || value.toDate >= value.date, {
    message: "End date must be on or after the start date",
    path: ["toDate"]
  });

export type Motion = z.infer<typeof motionSchema>;
export type CameraPose = z.infer<typeof cameraSchema>;
export type Fastener = z.infer<typeof fastenerSchema>;

/**
 * Must match the demand window in get_job_quantity_on_hand and the scheduling
 * sequence.
 */
export const ACTIVE_JOB_STATUSES: Database["public"]["Enums"]["jobStatus"][] = [
  "Planned",
  "Ready",
  "In Progress",
  "Paused"
];

/**
 * The jobs the scheduler places (`runLocationSchedule`): a change to any other
 * job moves nothing on the schedule.
 */
export const SCHEDULED_JOB_STATUSES = lifecycle.jobStatus.states.filter(
  (status) => lifecycle.jobStatus.is("active", status)
);

// Explicit list, not the complement of ACTIVE_JOB_STATUSES — active-but-late
// states like Overdue still surface indicators.
const JOB_STATUSES_WITHOUT_ORDER_STATUS = [
  "Draft",
  "Completed",
  "Cancelled",
  "Closed"
];

export function isJobOrderStatusHidden(
  jobStatus: string | null | undefined
): boolean {
  return !!jobStatus && JOB_STATUSES_WITHOUT_ORDER_STATUS.includes(jobStatus);
}

/**
 * Highest priority first. Draft, cancelled, closed and rejected are
 * intentionally excluded — a dead PO isn't a real order.
 */
export const PO_STATUS_PRIORITY: PurchaseOrderStatus[] = [
  "To Receive",
  "To Receive and Invoice",
  "Needs Approval",
  "To Review",
  "Planned",
  "To Invoice",
  "Completed"
];

/**
 * Highest priority first — picks the representative supply-job status when an
 * item is produced by more than one active job. In-flight states outrank merely
 * planned ones, mirroring PO_STATUS_PRIORITY.
 */
export const JOB_SUPPLY_STATUS_PRIORITY: JobStatus[] = [
  "In Progress",
  "Paused",
  "Ready",
  "Planned"
];

/**
 * What a short line asks for: a part we make and pull from stock is made;
 * anything the line buys, or a Buy and Make part, is ordered (MRP plans
 * Buy and Make as Buy).
 */
export function shortfallAction(
  methodType: string | null | undefined,
  replenishmentSystem: string | null | undefined
): "make" | "order" {
  return methodType === "Pull from Inventory" && replenishmentSystem === "Make"
    ? "make"
    : "order";
}

/**
 * The single source of truth for order-status precedence. Both the status filter
 * and JobOrderStatusBadge derive from this (the badge maps each category to its
 * icon/label), so they can never disagree. Order of the checks below IS the
 * precedence — keep the highest-priority indicator first.
 */
export function getJobOrderStatusCategory(
  status: ItemOrderStatus | undefined
): JobOrderStatusCategory | null {
  // Already pulled into the job — procurement is moot, so this outranks all
  // other indicators (and hides any stale PO still attached to the item).
  if (status?.isIssued) return "issued";

  // A still-unmet, priority-adjusted shortfall outranks the supply indicators —
  // see JobOrderStatusBadge for why.
  if (status?.needsOrder) return "needsOrder";

  // Made-to-order with no job producing it yet — the make-side of needsOrder.
  if (status?.needsJob) return "needsJob";

  if (status?.coveredByOnHand) return "inStock";

  switch (status?.status) {
    case "Planned":
      return "planned";
    case "Needs Approval":
    case "To Review":
      return "awaitingApproval";
    case "To Receive":
    case "To Receive and Invoice": {
      const fraction =
        status.ordered > 0 ? status.received / status.ordered : 0;
      if (fraction < 1) {
        return status.received > 0 ? "received" : "onOrder";
      }
      break;
    }
  }

  if (status?.supplyJobStatus) return "plannedJob";
  return null;
}

/**
 * Weekday flag columns on `shift`, Monday-first — the order people week rows
 * are dealt out in.
 */
export const WEEKDAYS_MONDAY_FIRST = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday"
] as const;

/**
 * The same weekday names Sunday-first — indexable directly by
 * `getDayOfWeek(date, "en-US")` (0 = Sunday).
 */
export const WEEKDAYS_SUNDAY_FIRST = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday"
] as const;

export const timeTypes = ["Setup", "Labor", "Machine"] as const;

/** The most runs the time analysis plots: the latest ones. */
export const timeAnalysisRunLimit = 2000;

/** A Closed job cannot be reopened, so its record must stay reviewable too. */
export const PRODUCTION_RECORD_REVIEWABLE_JOB_STATUSES = [
  "Completed",
  "Closed"
] as const;

export function isProductionRecordReviewable(
  status: string | null | undefined
): boolean {
  return PRODUCTION_RECORD_REVIEWABLE_JOB_STATUSES.some(
    (reviewable) => reviewable === status
  );
}

export const productionRecordActionValidator = z
  .discriminatedUnion("intent", [
    z.object({
      intent: z.literal("review"),
      requiresReason: zfd.text(z.enum(["true", "false"]).optional()),
      correctionReason: zfd.text(z.string().trim().max(2000).optional())
    }),
    z.object({
      intent: z.literal("confirm"),
      recordId: z.string().min(1),
      snapshotHash: z.string().min(1)
    })
  ])
  .superRefine((data, ctx) => {
    if (
      data.intent === "review" &&
      data.requiresReason === "true" &&
      !data.correctionReason
    ) {
      ctx.addIssue({
        code: "custom",
        message: "A correction needs a reason.",
        path: ["correctionReason"]
      });
    }
  });

/**
 * The input a shop-floor write takes to name its operator: with an API key,
 * the employee who did the work (`floorContext`).
 */
export const floorOperatorInput = {
  employeeId: z.string().min(1).optional()
};

const correctionReason = z
  .string()
  .trim()
  .min(1, { message: "Reason is required" })
  .max(500);

/** The two forms of a unit's traceability page. */
export const traceabilityCorrectionValidator = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("link"),
    materialId: z.string().min(1, { message: "Material is required" }),
    part: z.string().min(1, { message: "Lot or serial number is required" }),
    quantity: zfd.numeric(z.number().positive()),
    reason: correctionReason,
    idempotencyKey: z.string().min(1).max(200)
  }),
  z.object({
    intent: z.literal("reassign"),
    trackedActivityId: z.string().min(1),
    trackedEntityId: z.string().min(1),
    materialId: z.string().min(1, { message: "Material is required" }),
    reason: correctionReason
  })
]);

/**
 * Who reads the MRP run log: Material Planning, from Production or from
 * Purchasing. One run plans what is made and what is bought.
 */
export const planningRunReadersGate = Permissions.some(
  Permissions.Production.MaterialPlanning.View,
  Permissions.Purchasing.MaterialPlanning.View
);

// ─── Pre-cutover opening WIP jobs migration loader ─────────────────────────

export const MIGRATION_OPENING_WIP_MAX_ROWS = 200;

function isOpeningWipIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

const openingWipIsoDateField = z
  .string()
  .trim()
  .refine(isOpeningWipIsoDate, "Expected an ISO YYYY-MM-DD calendar date");

export const openingWipJobRowValidator = z.object({
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe("Immutable source job identifier preserved verbatim."),
  sourceObjectType: z.string().trim().min(1).max(128).optional(),
  parentExternalId: z.string().trim().min(1).max(256).optional(),
  sourceRevision: z.string().trim().min(1).max(128).optional(),
  payloadDigest: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, "payloadDigest must be a 64-character SHA-256 hex")
    .optional(),
  allowDuplicateExternalId: z.boolean().optional(),
  crosswalkKey: z.string().trim().min(1).max(128).optional(),
  jobNumber: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Optional readable jobId; auto-sequenced when omitted."),
  itemId: z.string().trim().min(1).optional(),
  itemExternalId: z.string().trim().min(1).optional(),
  locationId: z.string().trim().min(1).optional(),
  locationExternalId: z.string().trim().min(1).optional(),
  storageUnitId: z.string().trim().min(1).nullish(),
  storageUnitExternalId: z.string().trim().min(1).nullish(),
  unitOfMeasureCode: z.string().trim().min(1).max(32).optional(),
  status: z
    .enum(["Ready", "Released", "In Progress"])
    .default("In Progress")
    .describe("Job status ('Released' maps to 'Ready')."),
  quantityOrdered: z
    .number()
    .positive()
    .finite()
    .describe("Ordered job build quantity."),
  originalDate: openingWipIsoDateField.optional(),
  startedDate: openingWipIsoDateField.optional(),
  dueDate: openingWipIsoDateField.nullish(),
  postingDate: openingWipIsoDateField.describe(
    "Historical pre-cutover WIP journal posting date (YYYY-MM-DD)."
  ),
  period: z.string().trim().min(1).max(32).optional(),
  wipBalance: z
    .number()
    .min(0)
    .finite()
    .describe("Open work-in-progress balance on workInProgressAccount."),
  materialCost: z.number().min(0).finite().optional(),
  laborCost: z.number().min(0).finite().optional(),
  overheadCost: z.number().min(0).finite().optional(),
  outsideProcessingCost: z.number().min(0).finite().optional(),
  offsetAccountId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Optional offset GL account for the Provisional WIP journal; defaults to accountDefault.migrationClearingAccount."
    ),
  projectId: z.string().trim().min(1).nullish(),
  customerId: z.string().trim().min(1).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  dimensions: z.array(migrationDimensionTagValidator).max(32).optional(),
  supportingReferences: z
    .array(migrationSupportingRefValidator)
    .max(32)
    .optional()
});

export type OpeningWipJobRowInput = z.infer<typeof openingWipJobRowValidator>;

export const importOpeningWipJobsValidator = z.object({
  sourceSystem: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "sourceSystem may contain only letters, digits, '.', '_' and '-'"
    ),
  sourceCompanyId: z.string().trim().min(1).max(128),
  snapshotId: z.string().trim().min(1).max(128),
  batchId: z.string().trim().min(1).max(128).optional(),
  sourceRevision: z.string().trim().min(1).max(128).optional(),
  extractedAt: z.string().trim().min(1).max(64).optional(),
  cutoverDate: openingWipIsoDateField
    .optional()
    .describe(
      "Optional planned cutover date (YYYY-MM-DD); every job postingDate must precede it."
    ),
  dryRun: z
    .boolean()
    .describe(
      "True for a side-effect-free preview returning dispositions and confirmationToken; false to commit atomically."
    ),
  confirmationToken: z.string().trim().min(1).max(512).optional(),
  rows: z
    .array(openingWipJobRowValidator)
    .describe("1 to 200 open WIP jobs per batch (max 1 MiB payload).")
});

export type ImportOpeningWipJobsInput = z.infer<
  typeof importOpeningWipJobsValidator
>;
