// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { pickingListStatus } from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { MAX_PHOTO_CAPTURES } from "@carbon/utils/photo-captures";
import { parseAbsolute } from "@internationalized/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  MAX_PARTIAL_ID_TAG_REMARKS,
  MAX_PARTIAL_ID_TAGS
} from "#/utils/partialIdTags";

// Round an optional produced/scrap quantity to internal precision at parse, so a
// decimal typed on the floor is stored at the same scale everywhere.
const roundedOptionalQuantity = () =>
  zfd
    .numeric(z.number().min(0).optional())
    .transform((v) => (v === undefined ? v : round(v)));

export const documentTypes = [
  "Archive",
  "Document",
  "Presentation",
  "PDF",
  "Spreadsheet",
  "Text",
  "Image",
  "Video",
  "Audio",
  "Other"
] as const;

export const deadlineTypes = [
  "ASAP",
  "Hard Deadline",
  "Soft Deadline",
  "No Deadline"
] as const;

export const jobStatus = [
  "Draft",
  "Planned",
  "Ready",
  "In Progress",
  "Paused",
  "Completed",
  "Cancelled"
] as const;

export const jobOperationStatus = [
  "Todo",
  "Ready",
  "Waiting",
  "In Progress",
  "Paused",
  "Done",
  "Canceled"
] as const;

export const pickingListStatuses = [
  "Draft",
  "In Progress",
  "Completed",
  "Partial",
  "Cancelled"
] as const;

export const pickingListLineStatus = [
  "Pending",
  "Picked",
  "Short",
  "Cancelled"
] as const;

export const pickQuantityValidator = z.object({
  pickingListLineId: z.string().min(1),
  quantity: zfd.numeric(z.number().min(0)),
  markShort: zfd.text(z.string().optional())
});

/**
 * A picking list locks once Completed, Partial, or Cancelled — all terminal
 * outcomes. Reopening is ERP-only (requires the inventory `delete` permission),
 * so MES must never unlock one.
 */
export function isPickingListLocked(
  status: string | null | undefined
): boolean {
  return pickingListStatus.is("locked", status);
}

export const maintenanceDispatchPriority = [
  "Low",
  "Medium",
  "High",
  "Critical"
] as const;

export const maintenanceSeverity = [
  "Preventive",
  "Operator Performed",
  "Support Required",
  "OEM Required"
] as const;

export const maintenanceSource = [
  "Scheduled",
  "Reactive",
  "Non-Conformance"
] as const;

export const oeeImpact = ["Down", "Planned", "Impact", "No Impact"] as const;

export const convertEntityValidator = z.object({
  trackedEntityId: z.string(),
  newRevision: z.string(),
  quantity: z.coerce.number().positive().default(1)
});

export { inspectionFailedResult } from "@carbon/lib/production/shop-floor";

// The photos of an Inspection step, already uploaded under the step's folder.
// Whether each one exists, is an image and is enough is the server's decision
// (`checkStepFiles`); its name and type are read from storage. Bounded by the
// most photos a step can ask for, so a crafted post can't make the server look
// up an unbounded list while it holds the step locks.
const stepFiles = z
  .array(
    z.object({
      path: z.string().min(1),
      photoCaptureId: zfd.text(z.string().optional())
    })
  )
  .max(MAX_PHOTO_CAPTURES)
  .optional()
  .default([]);

export const stepRecordValidator = z.object({
  index: zfd.numeric(z.number()),
  // The unit a serial step is recorded for; the server keys the record by its
  // place in the unit axis, not by the client's index.
  trackedEntityId: zfd.text(z.string().optional()),
  jobOperationStepId: z.string(),
  value: zfd.text(z.string().optional()),
  numericValue: zfd.numeric(z.number().optional()),
  booleanValue: zfd
    .text(z.enum(["true", "false"]).transform((val) => val === "true"))
    .optional(),
  userValue: zfd.text(z.string().optional()),
  files: stepFiles,
  // The record window sends every photo the record keeps, so a photo it does
  // not send is removed. An older page sends none, and the record keeps its own.
  filesSent: zfd.checkbox({ trueValue: "true" })
});

/**
 * The record window starts a Measurement step empty, so recording one needs a
 * number: an empty field must not record a blank measurement.
 */
export const measurementStepRecordValidator = stepRecordValidator.extend({
  numericValue: zfd.numeric(z.number({ error: "Enter the measurement" }))
});

/**
 * One step recorded for several batch members at once (the batch view's
 * Record). Rows are the members the operator filled in; unchanged ones are
 * never sent, so a re-open can't re-trigger a step's backflush.
 */
export const batchStepRecordsValidator = z.object({
  records: z
    .array(
      z.object({
        jobOperationStepId: z.string().min(1),
        value: zfd.text(z.string().optional()),
        numericValue: zfd.numeric(z.number().optional()),
        booleanValue: zfd
          .text(z.enum(["true", "false"]).transform((val) => val === "true"))
          .optional(),
        userValue: zfd.text(z.string().optional()),
        files: stepFiles
      })
    )
    .min(1, { message: "Record at least one job" })
    // One row per job's step: the write upserts by step, and Postgres refuses
    // to touch one row twice in a statement.
    .refine(
      (records) =>
        new Set(records.map((r) => r.jobOperationStepId)).size ===
        records.length,
      { message: "Each job can be recorded once" }
    )
});

export const issueValidator = z.object({
  itemId: z.string().min(1, { message: "Item is required" }),
  jobOperationId: z.string().min(1, { message: "Job Operation is required" }),
  materialId: zfd.text(z.string().optional()),
  // When issuing an unplanned part from the shop floor (no materialId), scope the
  // newly-created jobMaterial to the step it was issued on so it shows on that step.
  jobOperationStepId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(z.number()),
  adjustmentType: z.enum(["Set Quantity", "Positive Adjmt.", "Negative Adjmt."])
});

export const suggestionValidator = z.object({
  suggestion: z.string().min(1, { message: "Suggestion is required" }),
  emoji: z.string().default("💡"),
  attachmentPath: z.string().optional(),
  path: z.string(),
  userId: zfd.text(z.string().optional()),
  sendToCarbon: zfd
    .text(z.string().optional())
    .transform((value) => value === "true")
});

export const productionEventType = ["Setup", "Labor", "Machine"] as const;

export const productionEventAction = ["Start", "End"] as const;

export const productionEventValidator = z.object({
  id: zfd.text(z.string().optional()),
  jobOperationId: z
    .string()
    .min(1, { message: "Job Operation ID is required" }),
  action: z.enum(productionEventAction, {
    error: "Action is required"
  }),
  type: z.enum(productionEventType, {
    error: "Type is required"
  }),
  workCenterId: zfd.text(z.string().optional()),
  trackedEntityId: zfd.text(z.string().optional()),
  // The 0-based unit-axis position this event is building — identical to the key
  // written to jobOperationStepRecord.index. Recorded on the tracked activity so
  // traceability can isolate this unit's step records from the operation's other
  // units. Omitted by the operation view (no unit paging).
  unitIndex: zfd.numeric(z.number().optional()),
  // Assembly clocking is single-phase: when set, starting this work type ends
  // any other open work type for the operator on this operation (so Setup and
  // Labor can never run at once). Omitted by the operation view.
  exclusive: zfd.text(z.string().optional()),
  // Set after the operator confirms a Start before earlier steps finished (step order Warn).
  allowOutOfOrder: zfd.text(z.string().optional()),
  // A Pause: why, from the company's pause reasons, and an optional note.
  pauseReasonId: zfd.text(z.string().optional()),
  notes: zfd.text(z.string().optional())
});

/** The Pause dialog's form: a reason is required there. */
export const pauseValidator = productionEventValidator.extend({
  pauseReasonId: z.string().min(1, { message: "Choose a pause reason" })
});

/** A Start refused under step order Warn: the dialog lists the steps and resubmits. */
export type OutOfOrderRefusal = { outOfOrder: string[]; message: string };

export const finishValidator = z.object({
  jobOperationId: z.string(),
  setupProductionEventId: zfd.text(z.string().optional()),
  laborProductionEventId: zfd.text(z.string().optional()),
  machineProductionEventId: zfd.text(z.string().optional())
});

export const issueTrackedEntityValidator = z.object({
  materialId: z.string().optional(),
  jobOperationId: z.string().optional(),
  itemId: z.string().optional(),
  // Batch mode: the pick covers every member of this operation batch — the
  // posting splits it pro-rata and resolves each member's own parent entity,
  // so parentTrackedEntityId is not sent.
  batchId: z.string().optional(),
  parentTrackedEntityId: z.string().optional(),
  children: z.array(
    z.object({
      trackedEntityId: z.string(),
      quantity: z.number()
    })
  ),
  // Assembly view only: the step + unit the operator was on when scanning, so the
  // consume can be attributed per-unit (and per-step) even for a batch parent where
  // every unit shares one lot entity. `unitNumber` is 1-based (currentUnitIndex + 1).
  jobOperationStepId: z.string().optional(),
  unitNumber: z.number().int().positive().optional(),
  // Set when policy is BlockWithOverride and operator typed a reason.
  overrideExpired: z.boolean().optional(),
  overrideReason: z.string().optional(),
  // Set after the operator confirms an issue past the requirement.
  allowOverIssue: z.boolean().optional()
});

export const baseQuantityValidator = finishValidator.extend({
  trackedEntityId: zfd.text(z.string().optional()),
  trackingType: z.enum(["Serial", "Batch", ""]).optional(),
  quantity: zfd.numeric(z.number().positive()),
  notes: zfd.text(z.string().optional())
});

export const nonScrapQuantityValidator = baseQuantityValidator;

/**
 * The completed quantity the page showed; the route skips a stale completion.
 */
export const completeQuantityValidator = nonScrapQuantityValidator.extend({
  expectedQuantityComplete: zfd.numeric(z.number().min(0).optional()),
  // The partial ID tags dialog stays open after the log, so it asks for the
  // result instead of a redirect.
  returnResult: zfd.checkbox({ trueValue: "true" })
});

export const scrapQuantityValidator = baseQuantityValidator.extend({
  scrapReasonId: zfd.text(z.string()),
  notes: zfd.text(z.string().optional())
});

/**
 * The approver who signs a scrap at the tablet, sent with the scrap form when
 * a scrap approval rule applies. Both are absent on the first submit;
 * `approvedValue` is the estimated value the approver was shown, so they sign
 * that value.
 */
export const scrapApproverValidator = z.object({
  approverId: zfd.text(z.string().optional()),
  approverPin: zfd.text(z.string().optional()),
  approvedValue: zfd.numeric(z.number().optional())
});

/**
 * Scrapping an already-made/staged BOM entity from the Materials section.
 * makeReplacement (Make-to-Order materials only) reopens the subassembly's
 * routing and spawns a replacement unit.
 */
export const scrapTrackedEntityValidator = z.object({
  scrapReasonId: zfd.text(z.string()),
  makeReplacement: zfd
    .text(z.string().optional())
    .transform((v) => v === "true" || v === "on"),
  notes: zfd.text(z.string().optional())
});

/**
 * Complete a job operation batch: per-member produced quantity (pre-filled with
 * the operation quantity) + optional per-member scrap. Quantities are decimal —
 * productionQuantity.quantity is NUMERIC (widened for weight/length UoMs) — and
 * are rounded to internal precision at parse.
 */
export const completeJobOperationBatchValidator = z.object({
  batchId: z.string().min(1, { message: "Batch is required" }),
  members: z
    .array(
      z.object({
        jobOperationId: z.string().min(1),
        // Optional: an excluded ("Not in this run") member's quantity input is
        // disabled and therefore omitted from FormData. The route forces
        // excluded members to 0 after validation and coerces an omitted
        // included quantity to 0, so `undefined` never reaches the posting.
        // Not integer-only: a job's operation quantity can be fractional (any
        // non-discrete unit of measure), so the pre-filled remainder — and the
        // operator's edit — must accept decimals, matching single-op completion
        // (baseQuantityValidator). An `.int()` here silently failed validation
        // and the modal never submitted. Rounded to internal precision at parse.
        quantity: roundedOptionalQuantity(),
        scrapQuantity: roundedOptionalQuantity(),
        // Batch-tracked output: the member's WIP entity finalized as the
        // produced lot. Its lot number was planned at batch creation and is
        // resolved server-side — never an operator input.
        trackedEntityId: zfd.text(z.string().optional()),
        // "Not in this run": the operation was not physically part of the
        // batch run — it detaches back to the schedule instead of being
        // marked Done. String flag (same idiom as productionEventValidator's
        // `exclusive`); the route maps "true" to a boolean for the posting.
        excluded: zfd.text(z.string().optional())
      })
    )
    .min(1)
});

/** A rework target naming a correction instead of an operation. */
export const CORRECTION_TARGET_PREFIX = "correction:";

/** The correction a rework target names, or null for an earlier operation. */
export function correctionIdOfTarget(target: string) {
  return target.startsWith(CORRECTION_TARGET_PREFIX)
    ? target.slice(CORRECTION_TARGET_PREFIX.length)
    : null;
}

export const triggerReworkValidator = z.object({
  jobId: z.string().min(1),
  triggeredAtJobOperationId: z.string().min(1),
  targetJobOperationId: z
    .string()
    .min(1, { message: "Target operation is required" })
    .refine((target) => correctionIdOfTarget(target) !== "", {
      message: "Choose a correction"
    }),
  reason: z.string().min(1, { message: "Reason is required" }),
  quantity: zfd.numeric(
    z.number().positive({ message: "Quantity must be greater than 0" })
  ),
  trackedEntityIds: zfd.json(z.array(z.string()).optional()),
  // Provenance link when the rework was triggered by an inspection
  // disposition (stamped on the Rework productionQuantity row).
  inspectionId: zfd.text(z.string().optional())
});

export const triggerCorrectionValidator = z.object({
  jobId: z.string().min(1),
  triggeredAtJobOperationId: z.string().min(1),
  jobCorrectionId: z.string().min(1, { message: "Choose a correction" }),
  reason: z.string().min(1),
  quantity: zfd.numeric(z.number().positive().default(1)),
  trackedEntityId: zfd.text(z.string().optional())
});

export const maintenanceDispatchValidator = z.object({
  workCenterId: z.string().min(1, { message: "Work Center is required" }),
  priority: z.enum(maintenanceDispatchPriority, {
    error: "Priority is required"
  }),
  severity: z.enum(maintenanceSeverity, {
    error: "Severity is required"
  }),
  oeeImpact: z.enum(oeeImpact, {
    error: "OEE Impact is required"
  }),
  suspectedFailureModeId: zfd.text(z.string().optional()),
  actualFailureModeId: zfd.text(z.string().optional()),
  content: zfd.text(z.string().optional()),
  actualStartTime: zfd.text(z.string().optional()),
  actualEndTime: zfd.text(z.string().optional())
});

export const serviceWorkSites = [
  "Depot",
  "Customer Site"
] as const satisfies readonly Database["public"]["Enums"]["serviceWorkSite"][];

export const serviceCoverages = [
  "Billable",
  "Warranty",
  "Contract"
] as const satisfies readonly Database["public"]["Enums"]["serviceCoverage"][];

/**
 * A job a technician opens on the floor or on site: the unit (a customer
 * asset or a unit On Rent, never both) or only its customer, the problem,
 * where the work happens, and who pays. It opens In Progress with the
 * technician's clock running.
 */
export const serviceJobNewValidator = z
  .object({
    customerAssetId: zfd.text(z.string().optional()),
    rentalAgreementLineId: zfd.text(z.string().optional()),
    customerId: z.string().min(1, { message: "Customer is required" }),
    problem: z.string().trim().min(1, { message: "Problem is required" }),
    workSite: z.enum(serviceWorkSites, { error: "Work site is required" }),
    coverage: z.enum(serviceCoverages, { error: "Coverage is required" })
  })
  .refine((job) => !(job.customerAssetId && job.rentalAgreementLineId), {
    message: "A job is on a sold unit or a rented one, not both",
    path: ["rentalAgreementLineId"]
  });

/**
 * My Time: a service job's total hours for one day. The job takes the
 * difference from the day's clock time as its manual entry.
 */
export const serviceDayHoursValidator = z.object({
  serviceJobId: z.string().min(1, { message: "Job is required" }),
  entryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Date is required" }),
  hours: zfd.numeric(
    z
      .number()
      .min(0, { message: "Hours cannot be negative" })
      .max(24, { message: "A day has 24 hours" })
  )
});

export const qualityIssuePriority = [
  "Low",
  "Medium",
  "High",
  "Critical"
] as const;

export const qualityIssueValidator = z.object({
  jobOperationId: z.string().min(1, { message: "Operation is required" }),
  description: z.string().min(1, { message: "Description is required" }),
  nonConformanceTypeId: z
    .string()
    .min(1, { message: "Issue type is required" }),
  priority: z.enum(qualityIssuePriority, {
    error: "Priority is required"
  }),
  trackedEntityId: zfd.text(z.string().optional())
});

export const scrapPartsValidator = z.object({
  jobOperationId: z.string().min(1),
  lines: zfd.json(
    z
      .array(
        z.union([
          z.object({
            materialId: z.string().min(1),
            trackedEntityId: z.string().min(1),
            quantity: z.number().positive(),
            replacementTrackedEntityId: z.string().min(1).optional()
          }),
          z.object({
            materialId: z.string().min(1),
            itemId: z.string().min(1),
            quantity: z.number().positive()
          })
        ])
      )
      .min(1, { message: "Pick a part" })
  ),
  scrapReasonId: z.string().min(1, { message: "Pick a reason" }),
  // The scrapJobPart posting decides which parts may come off the shelf.
  replacement: z.enum(["Shelf", "Water Spider"]),
  notes: zfd.text(z.string().optional()),
  idempotencyKey: z.string().min(1)
});

export const materialRequestValidator = z
  .object({
    jobOperationId: z.string().min(1),
    itemId: zfd.text(z.string().optional()),
    jobMaterialId: zfd.text(z.string().optional()),
    quantity: zfd.numeric(
      z.number().positive({ message: "Ask for more than zero" }).optional()
    ),
    note: zfd.text(z.string().trim().optional()),
    /** The unit on the operator's screen: a serial or batch part goes into it. */
    parentTrackedEntityId: zfd.text(z.string().optional())
  })
  // A UI hint: createMaterialRequest enforces it.
  .refine((request) => request.itemId || request.note, {
    path: ["note"],
    message: "Describe what you need"
  });

export const materialRequestDismissValidator = z.object({
  reason: zfd.text(
    z.string().trim().min(1, { message: "A reason is required" }).max(500)
  )
});

export const materialRequestDeliveryValidator = z
  .object({
    storageUnitId: zfd.text(z.string().optional()),
    quantity: zfd.numeric(
      z.number().positive({ message: "Deliver more than zero" }).optional()
    ),
    /** The serials or batches scanned for a tracked part, each `id:quantity`. */
    lots: zfd.repeatableOfType(
      zfd.text(
        z
          .string()
          .regex(/^[^:]+:\d+(\.\d+)?$/)
          .transform((lot) => {
            const at = lot.lastIndexOf(":");
            return {
              trackedEntityId: lot.slice(0, at),
              quantity: Number(lot.slice(at + 1))
            };
          })
      )
    )
  })
  // A bin and a quantity deliver together; neither only closes the request.
  .refine((delivery) => !delivery.storageUnitId === !delivery.quantity, {
    path: ["quantity"],
    message: "Choose a bin and a quantity"
  })
  .refine((delivery) => delivery.lots.length === 0 || !delivery.storageUnitId, {
    path: ["lots"],
    message: "Deliver from a bin or from lots, not both"
  });

/** The tags of one log: one line per container. */
export const partialIdTagsValidator = z.object({
  /** Made by the dialog for one log's save; Try again sends it again. */
  saveKey: z.string().uuid(),
  /** The Production quantity the log recorded; the save checks the tags against it. */
  productionQuantityId: z.string().min(1),
  jobOperationId: z.string().min(1),
  trackedEntityId: z.string().min(1).optional(),
  printerRouteId: z.string().min(1).optional(),
  lines: z
    .array(
      z.object({
        // Stored and printed at internal precision, like every quantity. A
        // line that rounds to nothing would make an empty container.
        quantity: z
          .number()
          .transform((v) => round(v))
          .pipe(z.number().positive()),
        remarks: z.string().max(MAX_PARTIAL_ID_TAG_REMARKS).optional()
      })
    )
    .min(1)
    .max(MAX_PARTIAL_ID_TAGS)
});

export const maintenanceDispatchIssueValidator = z.object({
  maintenanceDispatchItemId: z.string().min(1, {
    message: "Maintenance Dispatch Item is required"
  }),
  quantity: zfd.numeric(z.number()),
  adjustmentType: z.enum(["Positive Adjmt.", "Negative Adjmt."])
});

export const maintenanceDispatchIssueTrackedEntityValidator = z.object({
  maintenanceDispatchItemId: z.string(),
  children: z.array(
    z.object({
      trackedEntityId: z.string(),
      quantity: z.number()
    })
  )
});

/**
 * Inspection execution (mirrors the ERP quality module's validators — the
 * shared engine in @carbon/database/quality consumes these shapes).
 */
export const inspectionSampleValidator = z.object({
  inspectionId: z.string().min(1, { message: "Inspection is required" }),
  // Optional: update an existing sample in place (the grid's "Overall result"
  // row re-toggles an anonymous non-serial column). Serial parts upsert by the
  // tracked entity instead, so they don't need it.
  sampleId: zfd.text(z.string().optional()),
  // Optional: serial parts scan a discrete tracked entity; batch / inventory /
  // non-inventory parts record pass/fail without one.
  trackedEntityId: zfd.text(z.string().optional()),
  // Grid position of a new anonymous sample, so it reloads in the same place.
  position: zfd.numeric(z.number().int().min(0).optional()),
  // "Pending" registers a sample without a verdict (identify-only scan when an
  // inspection document drives per-feature measurements).
  status: z.enum(["Pending", "Passed", "Failed"], {
    error: "Status is required"
  }),
  notes: zfd.text(z.string().optional())
});

/**
 * A receipt or manual lot's verdict: no production outcome rides on it, so it
 * is only Accept or Reject, with the reason a Reject needs when nothing failed.
 */
export const inspectionVerdictValidator = z.object({
  decision: z.enum(["Accept", "Reject"], {
    error: "Decision is required"
  }),
  reason: zfd.text(z.string().optional()),
  // A reject opens an NCR unless the inspector turns it off, as in the ERP.
  createNcr: zfd.checkbox()
});

/**
 * One decision surface for closing an inspection lot: the verdict carries its
 * physical outcome. Accept completes the remaining lot; Reject/Partial split
 * the failed set between Scrap (reason) and Rework (upstream target op) — or
 * record only. Serial lots allocate per entity (two disjoint JSON id arrays);
 * non-serial lots allocate by quantity. The route recomputes every bucket from
 * the DB and clamps to the operation's remaining quantity — these fields are
 * operator intent, not trusted arithmetic.
 */
export const inspectionDispositionValidator = z
  .object({
    decision: z.enum(["Accept", "Reject", "Partial"], {
      error: "Decision is required"
    }),
    // The job operation, for postings + redirect back to the inspection view.
    operationId: z.string().min(1, { message: "Operation is required" }),
    setupProductionEventId: zfd.text(z.string().optional()),
    laborProductionEventId: zfd.text(z.string().optional()),
    machineProductionEventId: zfd.text(z.string().optional()),
    // Serial allocation: JSON string[] of tracked entity ids per outcome.
    scrapEntityIds: zfd.text(z.string().optional()),
    reworkEntityIds: zfd.text(z.string().optional()),
    // Non-serial allocation: quantities out of the failed/remainder count.
    scrapQuantity: zfd.numeric(z.number().min(0).optional()),
    reworkQuantity: zfd.numeric(z.number().min(0).optional()),
    // Shared outcome params.
    scrapReasonId: zfd.text(z.string().optional()),
    targetOperationId: zfd.text(z.string().optional()),
    reworkReason: zfd.text(z.string().optional()),
    // NCR is optional documentation — never required for scrap or rework.
    createNcr: zfd.text(z.enum(["true", "false"]).optional()),
    nonConformanceTypeId: zfd.text(z.string().optional())
  })
  .superRefine((data, ctx) => {
    const parseIds = (json: string | undefined): string[] => {
      if (!json) return [];
      try {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const scrapCount = parseIds(data.scrapEntityIds).length;
    const reworkCount = parseIds(data.reworkEntityIds).length;
    const hasScrap = scrapCount > 0 || (data.scrapQuantity ?? 0) > 0;
    const hasRework = reworkCount > 0 || (data.reworkQuantity ?? 0) > 0;
    if (hasScrap && !data.scrapReasonId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scrapReasonId"],
        message: "Scrap reason is required"
      });
    }
    if (hasRework && !data.targetOperationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetOperationId"],
        message: "Target operation is required"
      });
    }
    if (hasRework && !data.reworkReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reworkReason"],
        message: "Rework reason is required"
      });
    }
  });

/**
 * Progressive completion of passed units while the lot stays open — posts a
 * Production row per passed serial sample (or one linked bulk row for
 * non-serial counts) with sample-level provenance links.
 */
export const inspectionCompletePassedValidator = z.object({
  operationId: z.string().min(1, { message: "Operation is required" }),
  setupProductionEventId: zfd.text(z.string().optional()),
  laborProductionEventId: zfd.text(z.string().optional()),
  machineProductionEventId: zfd.text(z.string().optional())
});

export const inspectionMeasurementValidator = z.object({
  inspectionId: z.string().min(1, { message: "Inspection is required" }),
  // Absent = create an anonymous sample (non-serial grid columns).
  sampleId: zfd.text(z.string().optional()),
  // Grid position of the anonymous sample this save creates.
  position: zfd.numeric(z.number().int().min(0).optional()),
  inspectionFeatureId: z.string().min(1, { message: "Feature is required" }),
  // Numeric string for Measurement features; empty clears the reading.
  value: zfd.text(z.string().optional()),
  // Attribute (non-numeric) features toggle pass/fail instead of a value.
  passed: zfd.text(z.enum(["true", "false"]).optional()),
  notes: zfd.text(z.string().optional())
});

/**
 * Records the gauge used for one feature of a lot; an empty gaugeId clears it.
 */
export const inspectionGaugeValidator = z.object({
  inspectionId: z.string().min(1, { message: "Inspection is required" }),
  inspectionFeatureId: z.string().min(1, { message: "Feature is required" }),
  gaugeId: zfd.text(z.string().optional())
});

// The "Forgot to Clock Out?" prompt: the clock-out is the time being set.
/** "Forgot to clock out?": the time must be after the open entry's clock in. */
export const setClockOutValidator = z
  .object({
    intent: z.literal("clockOut"),
    clockIn: zfd.text(z.string().optional()),
    clockOut: z.string().min(1, { message: "Clock out is required" })
  })
  .superRefine((data, ctx) => {
    if (data.clockIn && !isAfterInstant(data.clockOut, data.clockIn)) {
      ctx.addIssue({
        code: "custom",
        path: ["clockOut"],
        message: "Clock out must be after you clocked in"
      });
    }
  });

/** True when instant `a` is after instant `b` (both ISO timestamps). */
function isAfterInstant(a: string, b: string) {
  try {
    return parseAbsolute(a, "UTC").compare(parseAbsolute(b, "UTC")) > 0;
  } catch {
    return true;
  }
}

type RdActivityRole = Database["public"]["Enums"]["rdActivityRole"];

/** One cell of the MES timesheet. Zero hours deletes the Draft entry. */
export const timesheetCellValidator = z.object({
  entryDate: z.string().min(1, { message: "Date is required" }),
  projectId: z.string().min(1, { message: "Project is required" }),
  projectElementId: zfd.text(z.string().optional()),
  laborCategoryId: z.string().min(1, { message: "Labor category is required" }),
  hours: zfd.numeric(
    z
      .number()
      .min(0, { message: "Hours cannot be negative" })
      .max(24, { message: "A day has 24 hours" })
  ),
  // DCAA mode: the reason for a late entry, and for a change to a saved one,
  // as in the ERP's cell validator.
  lateReason: zfd.text(z.string().trim().optional()),
  reason: zfd.text(z.string().trim().optional()),
  // R&D tax: the row's work location and research role, part of the cell's
  // key. A field that is not sent takes its default in save-timesheet-entry;
  // an empty one is none.
  workLocationId: z.string().optional(),
  rdActivityRole: z
    .union([
      z.enum([
        "Direct Research",
        "Direct Supervision",
        "Direct Support",
        "Not Qualified"
      ] satisfies [RdActivityRole, ...RdActivityRole[]]),
      z.literal("")
    ])
    .optional(),
  // Shop time (DCAA): the row's job and job operation, part of the cell's
  // key. An empty one is none; a field that is not sent matches any.
  jobId: z.string().optional(),
  jobOperationId: z.string().optional()
});
