// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The inputs of the postings MES calls, and the results it reads. Plain zod
// and types, so MES can type its calls without importing the ERP; the ERP
// validates with the same schemas.

import {
  type GateLevel,
  higherLevel,
  type PageGate
} from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import type { RdActivityRole } from "@carbon/utils/rd-tax";
import type { TimesheetEntryStatus } from "@carbon/utils/timekeeping";
import { z } from "zod";
import { type PermissionRule, resolvePermissions } from "./permissions";

/** Each `type` adds its own fields (`newTrackedEntityId`, `readableId`, …). */
export type IssueResult = { success: boolean; message?: string } & Record<
  string,
  unknown
>;

export const issueInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("convertEntity"),
    trackedEntityId: z.string(),
    newRevision: z.string(),
    quantity: z.number().positive().default(1)
  }),
  z.object({
    type: z.literal("jobCompleteMakeToOrder"),
    jobId: z.string(),
    quantityComplete: z.number()
  }),
  z.object({
    type: z.literal("jobOperation"),
    quantity: z.number(),
    id: z.string()
  }),
  // The strict backflush check of a "jobOperation" issue, with no writes. Its
  // own type, so an ERP that predates it refuses it rather than issuing.
  z.object({
    type: z.literal("jobOperationDryRun"),
    quantity: z.number(),
    id: z.string()
  }),
  z.object({
    type: z.literal("jobOperationBatchComplete"),
    trackedEntityId: z.string(),
    quantity: z.number(),
    jobOperationId: z.string(),
    notes: z.string().optional(),
    laborProductionEventId: z.string().optional(),
    machineProductionEventId: z.string().optional(),
    setupProductionEventId: z.string().optional(),
    // Provenance links for inspection-driven completions. The partial UNIQUE
    // index on productionQuantity.inspectionSampleId makes a re-post of the
    // same verdict fail instead of double-counting.
    inspectionId: z.string().optional(),
    inspectionSampleId: z.string().optional()
  }),
  z.object({
    type: z.literal("jobOperationBatchOutput"),
    jobOperationId: z.string(),
    trackedEntityId: z.string(),
    quantity: z.number(),
    readableId: z.string().optional().nullable()
  }),
  z.object({
    type: z.literal("jobOperationSerialComplete"),
    trackedEntityId: z.string(),
    quantity: z.number(),
    jobOperationId: z.string(),
    notes: z.string().optional(),
    laborProductionEventId: z.string().optional(),
    machineProductionEventId: z.string().optional(),
    setupProductionEventId: z.string().optional(),
    inspectionId: z.string().optional(),
    inspectionSampleId: z.string().optional()
  }),
  z.object({
    type: z.literal("jobOperationScrap"),
    jobOperationId: z.string(),
    quantity: z.number().positive(),
    scrapReasonId: z.string(),
    trackedEntityId: z.string().optional(),
    notes: z.string().optional(),
    laborProductionEventId: z.string().optional(),
    machineProductionEventId: z.string().optional(),
    setupProductionEventId: z.string().optional()
  }),
  z.object({
    type: z.literal("partToOperation"),
    id: z.string(),
    itemId: z.string(),
    quantity: z.number(),
    adjustmentType: z.enum([
      "Set Quantity",
      "Positive Adjmt.",
      "Negative Adjmt."
    ]),
    materialId: z.string().optional(),
    // Assembly view: when issuing an unplanned part (no materialId), scope the new
    // jobMaterial to this step so it surfaces on that step in the operator view.
    jobOperationStepId: z.string().optional(),
    // An item scan: refuse an issue that takes the material above what the
    // job requires. The check runs under the material's lock.
    refuseOverIssue: z.boolean().optional(),
    // A step backflush: the material's quantityIssued once this unit is
    // issued. A consuming issue takes only what still reaches it, read under
    // the material's lock, so an issue that committed since the caller
    // planned `quantity` is not issued again.
    maxQuantityIssued: z.number().optional()
  }),
  // A line feeder delivers a material request, and the request resolves, in
  // one transaction: an untracked part is issued from `storageUnitId`; the
  // serials or batches in `trackedEntities` are consumed into the unit the
  // request names, as a station scan consumes them. A request already
  // resolved posts nothing, so a retry is safe; one dismissed or cancelled is
  // refused. With neither, the request closes and no stock moves.
  z.object({
    type: z.literal("resolveMaterialRequest"),
    materialRequestId: z.string(),
    storageUnitId: z.string().optional(),
    quantity: z.number().positive().optional(),
    trackedEntities: z
      .array(
        z.object({
          trackedEntityId: z.string(),
          quantity: z.number().positive()
        })
      )
      .min(1)
      .optional()
  }),
  z.object({
    type: z.literal("scrapTrackedEntity"),
    trackedEntityId: z.string(),
    materialId: z.string(),
    parentTrackedEntityId: z.string(),
    scrapReasonId: z.string(),
    makeReplacement: z.boolean().optional()
  }),
  // Scrap parts at an operation (a material's own part, parts inside a kit,
  // or the serials and batches used) and have them replaced. Retried with the
  // same key, it books once.
  z.object({
    type: z.literal("scrapJobPart"),
    jobOperationId: z.string(),
    // A tracked part names the serial or batch that was used; an untracked
    // one, the item.
    lines: z
      .array(
        z.union([
          z.object({
            materialId: z.string(),
            trackedEntityId: z.string(),
            quantity: z.number().positive(),
            replacementTrackedEntityId: z
              .string()
              .optional()
              .describe(
                "With replacement Shelf, the batch the operator took off the shelf: it is issued to the unit from its bin. Required for a batch line then, refused otherwise."
              )
          }),
          z.object({
            materialId: z.string(),
            itemId: z.string(),
            quantity: z.number().positive()
          })
        ])
      )
      .min(1),
    scrapReasonId: z.string(),
    replacement: z
      .enum(["Shelf", "Water Spider"])
      .describe(
        "Who gets the replacement. Water Spider: a material request is made and the requirement reopens. Shelf: the operator takes it from the shelf; refused unless every part's item has operatorPicksScrapReplacement on and each is untracked or a batch used on the unit (not a serial, nor a part of a kit). A batch line names the batch taken in replacementTrackedEntityId."
      ),
    notes: z.string().optional(),
    idempotencyKey: z.string().min(1)
  }),
  z.object({
    type: z.literal("mergeTrackedEntities"),
    trackedEntityIds: z.array(z.string()).min(2),
    readableId: z.string().optional().nullable()
  }),
  z.object({
    type: z.literal("trackedEntitiesToBatch"),
    batchId: z.string(),
    itemId: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    ),
    overrideExpired: z.boolean().optional(),
    overrideReason: z.string().optional()
  }),
  z.object({
    type: z.literal("trackedEntitiesToOperation"),
    materialId: z.string().optional(),
    jobOperationId: z.string().optional(),
    itemId: z.string().optional(),
    parentTrackedEntityId: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    ),
    // Assembly view: the step + 1-based unit the operator was on, stamped onto the
    // Consume activity so issued quantities can be attributed per-unit/per-step even
    // for a batch parent (all units share one lot entity).
    jobOperationStepId: z.string().optional(),
    unitNumber: z.number().int().positive().optional(),
    overrideExpired: z.boolean().optional(),
    overrideReason: z.string().optional(),
    // Sent by the MES traveler scan. The posting then locks the job material
    // and refuses the issue when the requirement is already filled, so two
    // scans at once cannot both fill the same requirement.
    travelerScan: z.boolean().optional(),
    // Sent by the Issue dialog after the operator confirms an issue past the
    // requirement. Without it the posting refuses that issue with
    // `overIssue: true` in the error body.
    allowOverIssue: z.boolean().optional()
  }),
  // Starts a unit of the job for a free serial unit, and issues the unit into it, in one posting.
  z.object({
    type: z.literal("trackedEntityToNewUnit"),
    jobOperationId: z.string(),
    materialId: z.string(),
    trackedEntityId: z.string()
  }),
  z.object({
    type: z.literal("unconsumeTrackedEntities"),
    materialId: z.string(),
    parentTrackedEntityId: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    )
  }),
  z.object({
    type: z.literal("maintenanceDispatchInventory"),
    maintenanceDispatchId: z.string(),
    itemId: z.string(),
    unitOfMeasureCode: z.string(),
    quantity: z.number()
  }),
  z.object({
    type: z.literal("maintenanceDispatchTrackedEntities"),
    maintenanceDispatchId: z.string(),
    itemId: z.string(),
    unitOfMeasureCode: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    ),
    overrideExpired: z.boolean().optional(),
    overrideReason: z.string().optional()
  }),
  z.object({
    type: z.literal("maintenanceDispatchUnconsume"),
    maintenanceDispatchItemId: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    )
  }),
  z.object({
    type: z.literal("maintenanceDispatchUnissue"),
    maintenanceDispatchItemId: z.string()
  }),
  z.object({
    type: z.literal("serviceJobInventory"),
    serviceJobId: z.string(),
    itemId: z.string(),
    unitOfMeasureCode: z.string(),
    quantity: z.number().positive()
  }),
  z.object({
    type: z.literal("serviceJobTrackedEntities"),
    serviceJobId: z.string(),
    itemId: z.string(),
    unitOfMeasureCode: z.string(),
    children: z.array(
      z.object({
        trackedEntityId: z.string(),
        quantity: z.number()
      })
    ),
    overrideExpired: z.boolean().optional(),
    overrideReason: z.string().optional()
  }),
  // Puts a part issued to a service job back in stock. A serial or batch part
  // returns `children` (all its units when omitted); any other part returns
  // `quantity` (all of it when omitted). A line with nothing left is deleted.
  z.object({
    type: z.literal("serviceJobUnconsume"),
    serviceJobItemId: z.string(),
    quantity: z.number().positive().optional(),
    children: z
      .array(
        z.object({
          trackedEntityId: z.string(),
          quantity: z.number()
        })
      )
      .optional()
  })
]);

export const postPickingInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("inventory"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    quantity: z.number().positive(),
    locationId: z.string()
  }),
  // One scan's split across the kits that need the item, posted together.
  // `expectedPicked` is what each line had picked when the split was planned:
  // a line that moved since refuses the whole split.
  z.object({
    type: z.literal("inventoryLines"),
    pickingListId: z.string(),
    locationId: z.string(),
    picks: z
      .array(
        z.object({
          pickingListLineId: z.string(),
          quantity: z.number().positive(),
          expectedPicked: z.number().nonnegative()
        })
      )
      .min(1)
      .max(100)
  }),
  z.object({
    type: z.literal("unpickInventory"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    quantity: z.number().positive(),
    locationId: z.string()
  }),
  z.object({
    type: z.literal("serial"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    trackedEntityId: z.string(),
    fromStorageUnitId: z.string().nullable(),
    locationId: z.string()
  }),
  z.object({
    type: z.literal("batch"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    trackedEntityId: z.string(),
    fromStorageUnitId: z.string().nullable(),
    quantity: z.number().positive(),
    locationId: z.string()
  }),
  z.object({
    type: z.literal("unpickSerial"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    trackedEntityId: z.string(),
    locationId: z.string()
  }),
  z.object({
    type: z.literal("unpickBatch"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    trackedEntityId: z.string(),
    locationId: z.string()
  }),
  // Return the un-consumed remainder of a tracked (batch/serial) allocation from
  // the lineside shelf back to the warehouse source at job complete. Unlike
  // unpickBatch (all-or-nothing, keyed to the original picked entity), this walks
  // the picked entity's split lineage and moves whatever is still physically on
  // hand at the lineside bin — because a partial consume splits the remainder
  // into a NEW entity the picking line never references.
  z.object({
    type: z.literal("returnPickedRemainder"),
    pickingListId: z.string(),
    pickingListLineId: z.string(),
    trackedEntityId: z.string(),
    locationId: z.string()
  }),
  // Sweep what one Done operation left at lineside, or a whole job's
  // remainder. An operation whose job is Completed (it was the last one)
  // sweeps the whole job under either return policy; otherwise the operation
  // sweep no-ops unless companySettings.returnPickedMaterialTiming =
  // 'operation'. The job sweep requires job.status Completed or Cancelled
  // (cancelJob sweeps after it flips the status). Tracked lines
  // return via the split-lineage walk; untracked lines return
  // picked − returned − max(issued, owed) per job material, where `owed` holds
  // back what completion-time backflush still needs.
  z.object({
    type: z.literal("returnOperationRemainders"),
    jobOperationId: z.string()
  }),
  z.object({
    type: z.literal("returnJobRemainders"),
    jobId: z.string()
  })
]);

/** Optional posting date for an invoice or memo loaded before accounting setup. */
export const backdatedPostingDateInput = z.iso.date().optional();

export const postInventoryAdjustmentInput = z
  .object({
    adjustmentType: z.enum([
      "Positive Adjmt.",
      "Negative Adjmt.",
      "Set Quantity",
      "Scrap",
      "Unscrap"
    ]),
    itemId: z.string(),
    // Optional for Unscrap (resolved from the original scrap movement);
    // required for every other type, enforced by the app-layer validator.
    locationId: z.string().optional().nullable(),
    storageUnitId: z.string().optional().nullable(),
    trackedEntityId: z.string().optional().nullable(),
    // 0 is legal for Set Quantity (set to zero) and for a tracked Scrap/Unscrap
    // (full-entity quantity is resolved server-side); a negative magnitude is
    // never valid — direction comes from adjustmentType, not the sign.
    quantity: z.number().min(0),
    readableId: z.string().optional().nullable(),
    originalStorageUnitId: z.string().optional().nullable(),
    expirationDate: z.string().optional().nullable(),
    comment: z.string().optional().nullable(),
    // Required for Scrap (enforced below) — lands on the itemLedger row and
    // as a ScrapReason journal dimension. Unscrap
    // omits it: the reason is inherited from the original scrap movement.
    scrapReasonId: z.string().optional().nullable(),
    // Unscrap: the original scrap itemLedger row to reverse against. Optional —
    // resolved server-side from the tracked entity's newest Scrap movement.
    unscrapOfItemLedgerId: z.string().optional().nullable(),
    // The stock stripe of untracked stock, and of a NEW tracked entity: a
    // project with project stock, or null / omitted for common stock. An
    // existing tracked entity always moves in the stripe that holds it.
    projectId: z.string().optional().nullable()
  })
  .superRefine((data, ctx) => {
    if (data.adjustmentType === "Scrap" && !data.scrapReasonId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scrapReasonId"],
        message: "Scrap reason is required"
      });
    }
  });

/**
 * `success: false` means nothing was posted, with `error` null: the event is
 * not complete yet, or it was posted under the old job-tagged scheme, and
 * `reason` says which. A caller that needs the event posted must read
 * `success`; the operation-finish and job-completion catch-ups post it later.
 */
export type PostProductionEventResult =
  | { success: true }
  | { success: false; reason: string };

export const postProductionEventInput = z.object({
  productionEventId: z.string(),
  // Reverse the net journal lines previously posted for this event (e.g.
  // before deleting it) instead of posting its current state.
  reverse: z.boolean().optional()
});

export const batchOperationsInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create"),
    jobOperationIds: z.array(z.string()).min(1),
    locationId: z.string(),
    workCenterId: z.string().optional().nullable(),
    notes: z.string().optional().nullable(),
    // Create straight onto the floor (Active) instead of staging as Planned.
    release: z.boolean().optional(),
    // Output lot identity is planned, never typed on the floor: either every
    // member completes into one lot (mergeOutput + outputLotNumber), or each
    // batch-tracked member gets its own number (lotNumbers).
    mergeOutput: z.boolean().optional(),
    outputLotNumber: z.string().trim().min(1).optional().nullable(),
    lotNumbers: z
      .array(
        z.object({
          jobOperationId: z.string(),
          lotNumber: z.string().trim().min(1)
        })
      )
      .optional()
  }),
  z.object({
    type: z.literal("add"),
    batchId: z.string(),
    jobOperationIds: z.array(z.string()).min(1)
  }),
  z.object({
    type: z.literal("remove"),
    batchId: z.string(),
    jobOperationIds: z.array(z.string()).min(1)
  }),
  z.object({
    type: z.literal("update"),
    batchId: z.string(),
    workCenterId: z.string().nullable().optional()
  }),
  z.object({
    type: z.literal("release"),
    batchId: z.string()
  }),
  z.object({
    type: z.literal("unrelease"),
    batchId: z.string()
  }),
  z.object({
    type: z.literal("dissolve"),
    batchId: z.string()
  }),
  z.object({
    type: z.literal("complete"),
    batchId: z.string(),
    members: z
      .array(
        z.object({
          jobOperationId: z.string(),
          // Decimal, matching the MES validator: productionQuantity.quantity is
          // NUMERIC. An `.int()` here rejected every fractional completion the
          // (already decimal) MES validator let through. Rounded at parse.
          quantity: z
            .number()
            .min(0)
            .transform((v) => round(v)),
          scrapQuantity: z
            .number()
            .min(0)
            .transform((v) => round(v))
            .optional(),
          // Batch-tracked output: the member's WIP entity to finalize as the
          // produced lot, and the batch number to stamp on it.
          trackedEntityId: z.string().optional().nullable(),
          batchNumber: z.string().optional().nullable(),
          // "Not in this run": detach the member back to the schedule instead
          // of completing it. Its quantities must be 0.
          excluded: z.boolean().optional()
        })
      )
      .min(1)
  })
]);

export const recalculateInput = z.object({
  type: z.enum(["jobMakeMethodRequirements", "jobRequirements"]),
  id: z.string()
});

export const triggerReworkInput = z.object({
  jobId: z.string().min(1),
  triggeredAtJobOperationId: z.string().min(1),
  targetJobOperationId: z.string().min(1),
  reason: z.string().min(1),
  quantity: z.number().positive(),
  trackedEntityIds: z.array(z.string()).optional(),
  inspectionId: z.string().optional()
});

/**
 * Who may trigger rework. Here beside the input, so MES checks the same rule
 * the ERP posting declares.
 */
export const triggerReworkPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

/**
 * Sends units through one of the job's corrections: the correction's
 * operations (and materials) are added after the triggering operation, scoped
 * to the units, then the unit re-inspects there or continues.
 */
export const triggerCorrectionInput = z.object({
  jobId: z.string().min(1),
  triggeredAtJobOperationId: z.string().min(1),
  jobCorrectionId: z.string().min(1),
  reason: z.string().min(1),
  quantity: z.number().positive(),
  trackedEntityIds: z.array(z.string()).optional(),
  inspectionId: z.string().optional()
});

/**
 * Who may trigger a correction. Here beside the input, so MES checks the same
 * rule the ERP posting declares.
 */
export const triggerCorrectionPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

/** Who may adjust stock from MES (the `post-inventory-adjustment` gate). */
export const inventoryAdjustmentPermission = {
  "inventory.quantities": "Edit"
} as const satisfies PageGate;

export const jobScrapPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

/** Who may record a completed quantity at an operation. */
export const jobCompletePermission = {
  "production.jobs": "Create"
} as const satisfies PageGate;

/** Who may finish an operation or record a rework quantity. */
export const jobFinishPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

export const jobStepRecordPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

export const batchRecordPermission = {
  "production.batches": "Edit"
} as const satisfies PageGate;

/** The `post-picking` posting itself asks for no page; the MES route checks this. */
export const pickingPermission = {
  "inventory.pickingLists": "Edit"
} as const satisfies PageGate;

/** Who may work a maintenance dispatch: time, parts and new dispatches. */
export const maintenancePermission = {
  "resources.dispatches": "Edit"
} as const satisfies PageGate;

export const serviceJobCreatePermission = {
  "service.jobs": "Create"
} as const satisfies PageGate;

/** Who may work a service job: time, parts and findings. */
export const serviceJobEditPermission = {
  "service.jobs": "Edit"
} as const satisfies PageGate;

/**
 * Reject a receipt or manual inspection lot as the ERP's Reject Lot does: the
 * verdict, the inventory write-off of an untracked Inventory item, and an
 * optional NCR. MES sends it, since the write-off and NCR are ERP code.
 * `requireOpen` refuses a lot that is already dispositioned (MES rejects
 * once); the ERP leaves it off so a failed write-off can be retried.
 */
export const rejectInspectionInput = z.object({
  id: z.string(),
  nonConformanceTypeId: z.string().nullish(),
  createNcr: z.boolean().default(true),
  reason: z.string().trim().max(2000).nullish(),
  requireOpen: z.boolean().optional()
});

export const rescheduleInput = z.object({ jobId: z.string() });

export const postMaintenanceEventInput = z.object({
  maintenanceDispatchIds: z.array(z.string()).min(1)
});

/**
 * Complete, reopen or change the coverage of a service job, or post its time.
 * `post-time` reconciles the cost of the job's closed time entries with the
 * journal. Complete and a coverage change run the same reconcile; a coverage
 * change also reclasses the cost of the parts already issued.
 */
export const postServiceJobInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("complete"),
    serviceJobId: z.string().min(1),
    signedByName: z.string().optional(),
    signaturePath: z.string().optional()
  }),
  z.object({
    action: z.literal("reopen"),
    serviceJobId: z.string().min(1)
  }),
  z.object({
    action: z.literal("set-coverage"),
    serviceJobId: z.string().min(1),
    coverage: z.enum(["Billable", "Warranty", "Contract"])
  }),
  z.object({
    action: z.literal("post-time"),
    serviceJobId: z.string().min(1)
  })
]);

export type PostServiceJobResult = {
  success: true;
  serviceJobId: string;
  status: string;
  journalId: string | null;
};

export const createInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("nonConformanceTasks"),
    id: z.string()
  }),
  z.object({
    type: z.literal("purchaseOrderFromJob"),
    jobId: z.string(),
    purchaseOrdersBySupplierId: z.record(z.string(), z.string())
  }),
  z.object({
    type: z.literal("receiptDefault"),
    locationId: z.string()
  }),
  z.object({
    type: z.literal("receiptFromPurchaseOrder"),
    locationId: z.string().optional(),
    purchaseOrderId: z.string(),
    receiptId: z.string().optional()
  }),
  z.object({
    type: z.literal("receiptFromInboundTransfer"),
    warehouseTransferId: z.string(),
    receiptId: z.string().optional()
  }),
  z.object({
    type: z.literal("receiptFromSalesReturnOrder"),
    salesReturnOrderId: z.string(),
    receiptId: z.string().optional(),
    locationId: z.string().optional()
  }),
  z.object({
    type: z.literal("receiptFromWarehouseTransfer"),
    warehouseTransferId: z.string(),
    receiptId: z.string().optional()
  }),
  z.object({
    type: z.literal("receiptLineSplit"),
    quantity: z.number(),
    locationId: z.string(),
    receiptId: z.string(),
    receiptLineId: z.string()
  }),
  z.object({
    type: z.literal("shipmentDefault"),
    locationId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromPurchaseOrder"),
    locationId: z.string(),
    purchaseOrderId: z.string(),
    shipmentId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromWarehouseTransfer"),
    warehouseTransferId: z.string(),
    shipmentId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromPurchaseReturnOrder"),
    purchaseReturnOrderId: z.string(),
    shipmentId: z.string().optional(),
    locationId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromSalesReturnOrder"),
    salesReturnOrderId: z.string(),
    shipmentId: z.string().optional(),
    locationId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromSalesOrder"),
    locationId: z.string(),
    salesOrderId: z.string(),
    shipmentId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromSalesOrderLine"),
    locationId: z.string(),
    salesOrderLineId: z.string(),
    shipmentId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentLineSplit"),
    quantity: z.number(),
    locationId: z.string(),
    shipmentId: z.string(),
    shipmentLineId: z.string()
  }),
  z.object({
    type: z.literal("shipmentFromRentalAgreement"),
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string().optional()
  }),
  z.object({
    type: z.literal("receiptFromRentalAgreement"),
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string().optional()
  }),
  z.object({
    type: z.literal("shipmentFromCustomerContract"),
    customerContractId: z.string(),
    customerContractLineId: z.string().optional()
  }),
  z.object({
    type: z.literal("journalEntry")
  })
]);

export type CreateInput = z.input<typeof createInput>;

export type CreateResults = {
  nonConformanceTasks: { success: true };
  purchaseOrderFromJob: {
    success: true;
    purchaseOrderIdsBySupplierId: Record<string, string>;
  };
  // Why a serial job line was left off: none of its units are in stock there.
  shipmentFromSalesOrder: { id: string; warnings: string[] };
  shipmentFromSalesOrderLine: { id: string; warnings: string[] };
};

export type CreateResultFor<T extends CreateInput["type"]> =
  T extends keyof CreateResults ? CreateResults[T] : { id: string };

export type CreateResult = CreateResultFor<CreateInput["type"]>;

// Timesheets: one write path for the ERP and MES (the DCAA timekeeping
// controls live in `projects.service.ts`).

export const saveTimesheetEntryInput = z.object({
  employeeId: z.string().min(1),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  projectId: z.string().min(1),
  projectElementId: z.string().min(1).nullable(),
  laborCategoryId: z.string().min(1),
  hours: z.number().min(0).max(24),
  note: z.string().optional(),
  /** Required when the date is late in DCAA mode. */
  lateReason: z.string().optional(),
  /** Required to change a saved entry in DCAA mode. */
  reason: z.string().optional(),
  /**
   * `cell` (the grid) edits the one entry of a cell. `add` (Log time)
   * always inserts a new entry, as Phase 1a did.
   */
  mode: z.enum(["cell", "add"]).default("cell"),
  /** `add` only: the status of the new entry. Log time submits it in
   *  Standard mode; DCAA mode saves the owner's entry as Draft. */
  status: z.enum(["Draft", "Submitted"]).optional(),
  /**
   * The job the time was worked on (shop time under DCAA). Part of the
   * cell's key: null is a row with no job. Left out, a cell save matches its
   * entry whatever the job, as it did before jobs.
   */
  jobId: z.string().min(1).nullable().optional(),
  /** The job operation of shop time; part of the cell's key as `jobId` is. */
  jobOperationId: z.string().min(1).nullable().optional(),
  /**
   * Where the work took place (R&D tax). Left out, it is the employee's job
   * location; null means no location.
   */
  workLocationId: z.string().min(1).nullable().optional(),
  /**
   * The research role of the time (R&D tax). Left out, it is the labor
   * category's role; null means no role.
   */
  rdActivityRole: z
    .enum([
      "Direct Research",
      "Direct Supervision",
      "Direct Support",
      "Not Qualified"
    ] satisfies [RdActivityRole, ...RdActivityRole[]])
    .nullable()
    .optional()
});

export type SaveTimesheetEntryResult = {
  /** Null when nothing was saved (0 hours on an empty cell) or the entry was deleted. */
  entryId: string | null;
  status: TimesheetEntryStatus | null;
};

export const submitTimesheetWeekInput = z.object({
  employeeId: z.string().min(1),
  /** The week's Monday, `YYYY-MM-DD`. */
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The text the employee confirmed (DCAA mode). */
  certificationText: z.string().optional()
});

export type SubmitTimesheetWeekResult = {
  /** The entries it submitted. */
  entryIds: string[];
  /** Messages the caller shows; the week is submitted anyway. */
  warnings: string[];
};

export type PostingCaller = { userId: string; apiKey: boolean };

/** A person's own time needs membership; another person's time, or any API key, needs `other`. */
export function ownTimeRule(other: PageGate) {
  return (
    input: { employeeId: string },
    caller: PostingCaller
  ): PageGate | "employee" =>
    !caller.apiKey && input.employeeId === caller.userId ? "employee" : other;
}

export const postTimesheetInput = z.object({
  timesheetEntryIds: z.array(z.string()).min(1)
});

export type PostTimesheetResult = {
  success: true;
  postedEntryIds: string[];
  journalIds: string[];
};

/**
 * What MES may call, with the `type` values it sends (null: the input has no
 * `type`). The ERP's internal endpoint refuses anything else.
 */
export const MES_POSTINGS = {
  issue: [
    "convertEntity",
    "jobOperation",
    "jobOperationBatchComplete",
    "jobOperationDryRun",
    "jobOperationScrap",
    "jobOperationSerialComplete",
    "maintenanceDispatchInventory",
    "maintenanceDispatchTrackedEntities",
    "maintenanceDispatchUnissue",
    "mergeTrackedEntities",
    "partToOperation",
    "resolveMaterialRequest",
    "scrapJobPart",
    "scrapTrackedEntity",
    "serviceJobInventory",
    "serviceJobTrackedEntities",
    "serviceJobUnconsume",
    "trackedEntitiesToBatch",
    "trackedEntitiesToOperation",
    "trackedEntityToNewUnit",
    "unconsumeTrackedEntities"
  ],
  "post-picking": [
    "inventory",
    "inventoryLines",
    "unpickInventory",
    "serial",
    "batch",
    "unpickSerial",
    "unpickBatch",
    "returnOperationRemainders"
  ],
  "post-production-event": null,
  "post-maintenance-event": null,
  "post-service-job": null,
  "post-inventory-adjustment": null,
  create: ["nonConformanceTasks"],
  "batch-operations": ["complete"],
  recalculate: ["jobRequirements"],
  "trigger-rework": null,
  "trigger-correction": null,
  "reject-inspection": null,
  "save-timesheet-entry": null,
  "submit-timesheet-week": null,
  "post-timesheet": null
} as const satisfies Record<string, readonly string[] | null>;

export type MesPostingName = keyof typeof MES_POSTINGS;

const MES_POSTING_INPUTS = {
  issue: issueInput,
  "post-picking": postPickingInput,
  "post-production-event": postProductionEventInput,
  "post-maintenance-event": postMaintenanceEventInput,
  "post-service-job": postServiceJobInput,
  "post-inventory-adjustment": postInventoryAdjustmentInput,
  create: createInput,
  "batch-operations": batchOperationsInput,
  recalculate: recalculateInput,
  "trigger-rework": triggerReworkInput,
  "trigger-correction": triggerCorrectionInput,
  "reject-inspection": rejectInspectionInput,
  "save-timesheet-entry": saveTimesheetEntryInput,
  "submit-timesheet-week": submitTimesheetWeekInput,
  "post-timesheet": postTimesheetInput
} satisfies Record<MesPostingName, z.ZodType>;

/**
 * Whether `input` is what the posting `name` takes, by its schema. The posting
 * gets `input` itself, not the parse: it parses again only for a caller.
 */
export function isMesPostingInput<K extends MesPostingName>(
  name: K,
  input: unknown
): input is z.input<(typeof MES_POSTING_INPUTS)[K]> {
  return MES_POSTING_INPUTS[name].safeParse(input).success;
}

/** Whether MES may call `name` with this input. */
export function isMesPosting(
  name: string,
  input: unknown
): name is MesPostingName {
  if (!Object.hasOwn(MES_POSTINGS, name)) return false;
  const types: readonly string[] | null = MES_POSTINGS[name as MesPostingName];
  if (types === null) return true;
  const type = (input as { type?: unknown } | null)?.type;
  return typeof type === "string" && types.includes(type);
}

// --- Posting permissions -----------------------------------------------------
// Here, not in the ERP, so an MES route names the same rule the ERP posting
// checks: the ERP's `postingPermissions` lists these very constants.

/** Who may issue, consume, complete or convert stock, per `type`. */
export const issueMaterialPermission = {
  by: "type",
  rules: {
    convertEntity: { "inventory.trackedEntities": "Edit" },
    jobCompleteMakeToOrder: {},
    jobOperation: { "production.jobs": "Edit" },
    jobOperationBatchComplete: { "production.batches": "Edit" },
    jobOperationDryRun: { "production.jobs": "Edit" },
    jobOperationBatchOutput: { "production.batches": "Edit" },
    jobOperationSerialComplete: { "production.jobs": "Edit" },
    jobOperationScrap: { "production.jobs": "Edit" },
    partToOperation: { "production.jobs": "Edit" },
    resolveMaterialRequest: { "inventory.pickingLists": "Edit" },
    scrapJobPart: { "production.jobs": "Edit" },
    scrapTrackedEntity: { "production.jobs": "Edit" },
    mergeTrackedEntities: { "inventory.trackedEntities": "Edit" },
    trackedEntitiesToBatch: { "production.batches": "Edit" },
    trackedEntitiesToOperation: { "production.jobs": "Edit" },
    trackedEntityToNewUnit: { "production.jobs": "Edit" },
    unconsumeTrackedEntities: { "production.jobs": "Edit" },
    maintenanceDispatchInventory: { "resources.dispatches": "Edit" },
    maintenanceDispatchTrackedEntities: { "resources.dispatches": "Edit" },
    maintenanceDispatchUnconsume: { "resources.dispatches": "Edit" },
    maintenanceDispatchUnissue: { "resources.dispatches": "Edit" },
    serviceJobInventory: { "service.jobs": "Edit" },
    serviceJobTrackedEntities: { "service.jobs": "Edit" },
    serviceJobUnconsume: { "service.jobs": "Edit" }
  }
} as const satisfies PermissionRule<z.output<typeof issueInput>>;

export const postProductionEventPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

export const recalculateRequirementsPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

export const batchOperationPermission = {
  "production.batches": "Edit"
} as const satisfies PageGate;

export const rejectInspectionPermission = {
  "quality.inspections": "Edit"
} as const satisfies PageGate;

/** An operation's timer, which MES runs itself (`@carbon/lib/production/timer`) and the ERP's API runs too. */
export const timerStartPermission = {
  "production.jobs": "Create"
} as const satisfies PageGate;

export const timerEndPermission = {
  "production.jobs": "Edit"
} as const satisfies PageGate;

/**
 * The permission of each posting MES calls, and of the timer it runs: an MES
 * route that writes past RLS takes its gate from here (`postingGate`).
 */
export const MES_POSTING_PERMISSIONS = {
  issue: issueMaterialPermission,
  "post-production-event": postProductionEventPermission,
  "post-maintenance-event": maintenancePermission,
  "post-service-job": serviceJobEditPermission,
  "post-inventory-adjustment": inventoryAdjustmentPermission,
  "batch-operations": batchOperationPermission,
  recalculate: recalculateRequirementsPermission,
  "trigger-rework": triggerReworkPermission,
  "trigger-correction": triggerCorrectionPermission,
  "reject-inspection": rejectInspectionPermission,
  "operation-timer": {
    by: "action",
    rules: { Start: timerStartPermission, End: timerEndPermission }
  }
} as const;

type PostingRule =
  (typeof MES_POSTING_PERMISSIONS)[keyof typeof MES_POSTING_PERMISSIONS];

/** A keyed rule needs the value it is keyed by (an issue's `type`); a page gate needs nothing. */
type PostingGateArgs<R> = R extends { rules: infer M }
  ? [value: keyof M & string]
  : [];

/**
 * The gate of one posting (or the timer) for the value its rule is keyed by,
 * from the same rule the ERP checks: `postingGate("issue", "convertEntity")`.
 * Pass it to `authorize`, or merge several with `combineGates`.
 */
export function postingGate<K extends keyof typeof MES_POSTING_PERMISSIONS>(
  name: K,
  ...[value]: PostingGateArgs<(typeof MES_POSTING_PERMISSIONS)[K]>
): PageGate {
  const rule: PostingRule = MES_POSTING_PERMISSIONS[name];
  const input: Record<string, string> =
    "by" in rule && value !== undefined ? { [rule.by]: value } : {};
  const required = resolvePermissions(rule, input);
  if (required === "employee") return {};
  if (typeof required === "string") {
    throw new Error(`The ${name} posting has no page gate`);
  }
  return required;
}

/** Every gate at once: each page at the highest level any of them asks. */
export function combineGates(...gates: PageGate[]): PageGate {
  const combined: Record<string, GateLevel> = {};
  for (const gate of gates) {
    for (const [page, level] of Object.entries(gate) as [string, GateLevel][]) {
      const held = combined[page];
      combined[page] = held ? (higherLevel(held, level) as GateLevel) : level;
    }
  }
  return combined as PageGate;
}
