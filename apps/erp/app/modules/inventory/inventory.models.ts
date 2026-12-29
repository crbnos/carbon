// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { GateLevel } from "@carbon/database/access";
import {
  pickingListStatus,
  stockTransferStatus,
  warehouseTransferStatus
} from "@carbon/database/lifecycle";
import { EPSILON, equals, round } from "@carbon/database/precision";
import { getFieldDef } from "@carbon/utils/field-registry";
import {
  isFieldAvailableOnSurfaces,
  SURFACES_BY_TARGET_TYPE,
  TARGET_TYPES,
  TRANSACTION_SURFACES
} from "@carbon/utils/rules";
import {
  conditionAstFormField,
  RULE_SEVERITIES
} from "@carbon/utils/rules-schema";
import { parseDate } from "@internationalized/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { batchPropertyDataTypes } from "~/modules/items/items.models";
import {
  booleanField,
  migrationDimensionTagValidator,
  migrationSupportingRefValidator
} from "~/modules/shared/shared.models";

export const demandPeriodTypes = ["Week", "Day", "Month"] as const;
export const demandSourceTypes = ["Sales Order", "Job Material"] as const;

/**
 * Stockable item types — the subset of the shared `itemType` list that can
 * hold inventory. Services are Non-Inventory (never stocked, counted, planned,
 * or storage-ruled), so they are deliberately excluded here.
 */
export const inventoryItemTypes = [
  "Part",
  "Material",
  "Tool",
  "Consumable"
] as const;

export const itemLedgerTypes = [
  "Purchase",
  "Sale",
  "Positive Adjmt.",
  "Negative Adjmt.",
  "Transfer",
  "Consumption",
  "Output",
  "Assembly Consumption",
  "Assembly Output"
] as const;

export const itemLedgerDocumentTypes = [
  "Sales Shipment",
  "Sales Invoice",
  "Sales Return Receipt",
  "Sales Credit Memo",
  "Purchase Receipt",
  "Purchase Invoice",
  "Purchase Return Shipment",
  "Purchase Credit Memo",
  "Transfer Shipment",
  "Transfer Receipt",
  "Service Shipment",
  "Service Invoice",
  "Service Credit Memo",
  "Posted Assembly",
  "Inventory Receipt",
  "Inventory Shipment",
  "Direct Transfer",
  "Job Consumption",
  "Job Receipt",
  "Batch Split",
  "Purchase Order",
  "Maintenance Consumption",
  "Non-Conformance",
  "Inbound Inspection",
  "Project Issue"
] as const;

export const trackedEntityStatus = [
  "Available",
  "Consumed",
  "On Hold",
  "Reserved",
  "Rejected",
  "Scrapped"
] as const;

export const replenishmentSystemTypes = [
  "Buy",
  "Make",
  "Buy and Make"
] as const;

/**
 * Kanban-specific replenishment systems. Distinct from `replenishmentSystemTypes`
 * (an item-level enum used by planning/MRP): a kanban can Buy, Make, or Transfer.
 */
export const kanbanReplenishmentSystemTypes = [
  "Buy",
  "Make",
  "Transfer"
] as const;

export const receiptSourceDocumentType = [
  // "Sales Order",
  // "Sales Invoice",
  "Sales Return Order",
  "Purchase Order",
  "Purchase Invoice",
  // "Purchase Return Order",
  "Inbound Transfer",
  "Rental Agreement"
  // "Outbound Transfer",
  // "Manufacturing Consumption",
  // "Manufacturing Output",
] as const;

export const receiptStatusType = [
  "Draft",
  "Pending",
  "Posted",
  "Voided"
] as const;

export const receiptInspectionStatusType = [
  "Not Required",
  "Pending Inspection",
  "Inspection In Progress",
  "Inspection Passed",
  "Inspection Failed",
  "Partially Passed",
  "Put Away"
] as const;

export const batchPropertyValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    itemId: z.string().min(1, { message: "Item ID is required" }),
    label: z.string().min(1, { message: "Label is required" }),
    dataType: z.enum(batchPropertyDataTypes),
    listOptions: z.string().min(1).array().optional(),
    configurationParameterGroupId: z.string().optional()
  })
  .refine(
    (data) => {
      if (data.dataType === "list") {
        return !!data.listOptions;
      }
      return true;
    },
    { message: "List options are required", path: ["listOptions"] }
  );

export const batchPropertyOrderValidator = z.object({
  id: z.string().min(1, { message: "ID is required" }),
  sortOrder: zfd.numeric(z.number().min(0))
});

/**
 * Manual override of a tracked entity's expirationDate. Reason is required
 * because the override is recorded on the entity's attributes JSONB so the
 * trace popover can surface it later.
 */
export const trackedEntityExpiryValidator = z.object({
  trackedEntityId: z.string().min(1),
  // ISO date (YYYY-MM-DD). Empty clears the column entirely.
  expirationDate: zfd.text(z.string().optional()),
  reason: z
    .string()
    .min(3, { message: "Reason must be at least 3 characters" })
    .max(500)
});

/**
 * Header create/update. `storageUnitIds` and `itemType` are the optional scope
 * used at creation to generate the count lines; they are not stored columns of
 * their own (they live under the header's `scope` JSONB).
 */
export const inventoryCountValidator = z.object({
  id: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  isBlind: zfd.checkbox(),
  notes: zfd.text(z.string().optional()),
  storageUnitIds: zfd.repeatableOfType(z.string()).optional(),
  itemType: zfd.text(z.enum(inventoryItemTypes).optional())
});

/**
 * Per-line count entry. A blank `countedQuantity` (undefined) means "not counted"
 * and is skipped at post — only an explicit 0 zeroes stock. Counted quantities
 * are non-negative, which guarantees on-hand never goes negative.
 */
export const inventoryCountLineValidator = z.object({
  id: z.string().min(1),
  countedQuantity: zfd.numeric(
    z
      .number()
      .min(0, { message: "Counted quantity cannot be negative" })
      .optional()
  )
});

/**
 * A scanned or typed code on a count, in one storage unit. `itemId` picks the
 * item when the code matches 2 or more items, or names the item of a new
 * serial or batch number. `quantity` is a batch's or an untracked item's count.
 */
export const inventoryCountScanValidator = z.object({
  storageUnitId: zfd.text(z.string().optional()),
  code: z.string().trim().min(1, { message: "Code is required" }),
  itemId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(
    z.number().min(0, { message: "Quantity cannot be negative" }).optional()
  )
});

/** A unit the counter adds by hand from a group's expanded row. */
export const inventoryCountUnitValidator = z.object({
  storageUnitId: zfd.text(z.string().optional()),
  code: z.string().trim().min(1, { message: "Serial / Batch is required" }),
  itemId: z.string().min(1, { message: "Item is required" }),
  quantity: zfd.numeric(
    z.number().min(0, { message: "Quantity cannot be negative" }).optional()
  )
});

/**
 * A count results file: Item, Storage Unit, Serial / Batch, Counted Quantity.
 */
export const inventoryCountImportValidator = z.object({
  file: zfd.file()
});

/** Put a cost of the user's own on one serial unit in stock (FIFO / LIFO). */
export const serialUnitRecostValidator = z.object({
  trackedEntityId: z.string().min(1, { message: "Unit is required" }),
  unitCost: zfd.numeric(
    z.number().min(0, { message: "Unit cost cannot be negative" })
  ),
  offsetAccountId: zfd.text(z.string().optional()),
  postingDate: z.string().min(1, { message: "Posting date is required" })
});

/**
 * Exactly the types the post-inventory-adjustment server function accepts —
 * NOT itemLedgerTypes. That wider ledger enum leaked into the published API
 * schema here, so API/MCP callers were offered "Purchase" etc. and every such
 * call failed with the generic fallback message. Keep in sync with the server
 * function's payloadValidator.
 */
export const inventoryAdjustmentTypes = [
  "Positive Adjmt.",
  "Negative Adjmt.",
  "Set Quantity",
  "Scrap",
  "Unscrap"
] as const;

export const inventoryAdjustmentValidator = z
  .object({
    itemId: z.string().min(1, { message: "Item ID is required" }),
    // Required for every adjustment except Unscrap, where the server function
    // resolves the location from the original scrap movement (a Scrapped
    // tracked-entity row carries no location). Enforced in the refine below.
    locationId: zfd.text(z.string().optional()),
    storageUnitId: zfd.text(z.string().optional()),
    originalStorageUnitId: zfd.text(z.string().optional()),
    adjustmentType: z.enum(inventoryAdjustmentTypes),
    quantity: zfd.numeric(z.number()),
    trackedEntityId: zfd.text(z.string().optional()),
    readableId: zfd.text(z.string().optional()),
    expirationDate: zfd.text(z.string().optional()),
    comment: zfd.text(z.string().optional()),
    // Required for Scrap (enforced below); lands on the itemLedger row and as
    // a ScrapReason journal dimension. Unscrap
    // omits it — the server function inherits the reason from the original scrap
    // movement it reverses.
    scrapReasonId: zfd.text(z.string().optional()),
    // Unscrap: the original scrap movement to reverse against (resolved
    // server-side from the tracked entity when omitted).
    unscrapOfItemLedgerId: zfd.text(z.string().optional()),
    // The stock owner of untracked stock (Projects Phase 2a): a project with
    // project stock, or omitted for common stock. The quantities page passes
    // the row's owner; an existing tracked entity keeps its own.
    projectId: zfd.text(z.string().optional()),
    // Set by serial-tracked forms so the quantity can be capped server-side.
    requiresSerialTracking: zfd
      .text(z.string().optional())
      .transform((val) => val === "true")
  })
  .superRefine((data, ctx) => {
    // A serial number is a single unique unit — whether setting a target or
    // applying a delta, its resulting/moved quantity can never exceed 1.
    if (data.requiresSerialTracking && Math.abs(data.quantity) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quantity"],
        message: "Serial items can only have a quantity of 1"
      });
    }
    if (data.adjustmentType === "Scrap" && !data.scrapReasonId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scrapReasonId"],
        message: "Scrap reason is required"
      });
    }
    if (data.adjustmentType !== "Unscrap" && !data.locationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["locationId"],
        message: "Location is required"
      });
    }
  });

/** Gives stock with no batch number a batch, in the storage unit it is in. */
export const assignBatchValidator = z.object({
  locationId: z.string().min(1, { message: "Location is required" }),
  storageUnitId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(
    z.number().positive({ message: "Quantity must be greater than 0" })
  ),
  readableId: z.string().trim().min(1, { message: "Batch number is required" }),
  expirationDate: zfd.text(z.string().optional())
});

/**
 * Corrects a posted stock movement: the user enters the SIGNED quantity the
 * movement should have been; the server function derives the delta against the
 * movement's current effective quantity and books one opposite movement linked
 * via correctionOfItemLedgerId.
 */
export const stockMovementCorrectionValidator = z.object({
  correctedQuantity: zfd.numeric(z.number()),
  comment: zfd.text(z.string().optional())
});

export const itemLedgerValidator = z.object({
  postingDate: zfd.text(z.string().optional()),
  entryType: z.enum(itemLedgerTypes),
  documentType: z.union([z.enum(itemLedgerDocumentTypes), z.undefined()]),
  documentId: z.string().optional(),
  itemId: z.string().min(1, { message: "Item is required" }),
  locationId: z.string().optional(),
  storageUnitId: z.string().optional(),
  quantity: z.number()
});

export const kanbanValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    itemId: z.string().min(1, { message: "Item is required" }),
    replenishmentSystem: z.enum(kanbanReplenishmentSystemTypes, {
      error: "Replenishment system is required"
    }),
    autoRelease: zfd.checkbox(),
    autoStartJob: zfd.checkbox(),
    completedBarcodeOverride: zfd.text(z.string().optional()),
    quantity: zfd.numeric(
      z
        .number()
        .int({ message: "Quantity must be a whole number" })
        .min(1, { message: "Quantity must be at least 1" })
    ),
    locationId: z.string().min(1, { message: "Location is required" }),
    storageUnitId: zfd.text(z.string().optional()),
    fromStorageUnitId: zfd.text(z.string().optional()),
    supplierId: zfd.text(z.string().optional()),
    purchaseUnitOfMeasureCode: zfd.text(z.string().optional()),
    conversionFactor: zfd.numeric(z.number().min(0).default(1)),
    replenishmentLevel: zfd.numeric(
      z
        .number()
        .min(0, { message: "Replenishment level must be 0 or more" })
        .optional()
    )
  })
  .refine(
    (data) => (data.replenishmentSystem === "Buy" ? !!data.supplierId : true),
    {
      message: "Supplier is required",
      path: ["supplierId"]
    }
  )
  // A Transfer moves stock between two storage units, so it needs a source
  // (fromStorageUnitId) and a destination (storageUnitId).
  .refine(
    (data) =>
      data.replenishmentSystem === "Transfer" ? !!data.fromStorageUnitId : true,
    {
      message: "From storage unit is required",
      path: ["fromStorageUnitId"]
    }
  )
  .refine(
    (data) =>
      data.replenishmentSystem === "Transfer" ? !!data.storageUnitId : true,
    {
      message: "To storage unit is required",
      path: ["storageUnitId"]
    }
  )
  .refine(
    (data) =>
      data.replenishmentSystem === "Transfer"
        ? data.fromStorageUnitId !== data.storageUnitId
        : true,
    {
      message: "From and to storage units must be different",
      path: ["storageUnitId"]
    }
  )
  // Only a Transfer kanban has a To storage unit to watch.
  .refine(
    (data) =>
      data.replenishmentSystem === "Transfer" ||
      data.replenishmentLevel === undefined,
    {
      message: "Only a transfer kanban can have a replenishment level",
      path: ["replenishmentLevel"]
    }
  );

export const receiptValidator = z.object({
  id: z.string().min(1),
  receiptId: z.string().min(1, { message: "Receipt ID is required" }),
  locationId: zfd.text(z.string().optional()),
  sourceDocument: z.enum(receiptSourceDocumentType).optional(),
  sourceDocumentId: zfd.text(
    z.string().min(1, { message: "Source Document ID is required" })
  ),
  externalDocumentId: zfd.text(z.string().optional()),
  sourceDocumentReadableId: zfd.text(z.string().optional()),
  supplierId: zfd.text(z.string().optional())
});

export const storageUnitValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  locationId: z.string().min(1, { message: "Location ID is required" }),
  warehouseId: zfd.text(z.string().optional()),
  parentId: zfd.text(z.string().optional()),
  workCenterId: zfd.text(z.string().optional()),
  storageTypeIds: zfd.repeatableOfType(z.string()).default([]),
  // Stored as storageUnit.nettable = !nonNettable (see upsertStorageUnit).
  nonNettable: zfd.checkbox(),
  kitRack: zfd.checkbox()
});

export const storageTypeValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  // Stored as storageType.nettable = !nonNettable (see upsertStorageType).
  nonNettable: zfd.checkbox()
});

export const shipmentStatusType = [
  "Draft",
  "Pending",
  "Posted",
  "Voided"
] as const;

export const shipmentSourceDocumentType = [
  "Sales Order",
  // "Sales Invoice",
  "Sales Return Order",
  "Purchase Order",
  // "Purchase Invoice",
  "Purchase Return Order",
  // "Inbound Transfer",
  "Outbound Transfer",
  "Rental Agreement",
  "Customer Contract"
] as const;

export const shippingCarrierType = [
  "UPS",
  "FedEx",
  "USPS",
  "DHL",
  "Other"
] as const;

export const shipmentValidator = z.object({
  id: z.string().min(1),
  shipmentId: z.string().min(1, { message: "Receipt ID is required" }),
  locationId: zfd.text(z.string().optional()),
  sourceDocument: z.enum(shipmentSourceDocumentType).optional(),
  sourceDocumentId: zfd.text(
    z.string().min(1, { message: "Source Document ID is required" })
  ),
  trackingNumber: zfd.text(z.string().optional()),
  shippingMethodId: zfd.text(z.string().optional()),
  sourceDocumentReadableId: zfd.text(z.string().optional()),
  customerId: zfd.text(z.string().optional())
});

const meterValue = z
  .string()
  .refine((v) => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0), {
    message: "Enter a meter reading of 0 or more"
  });

export const shipmentFixedAssetLineUpdateValidator = z.discriminatedUnion(
  "field",
  [
    z.object({
      id: z.string().min(1),
      field: z.literal("shipped"),
      value: booleanField()
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("serialNumber"),
      value: z.string()
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("meter"),
      value: meterValue
    })
  ]
);

export const receiptFixedAssetLineUpdateValidator = z.discriminatedUnion(
  "field",
  [
    z.object({
      id: z.string().min(1),
      field: z.literal("received"),
      value: booleanField()
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("serialNumber"),
      value: z.string()
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("meter"),
      value: meterValue
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("notes"),
      value: z.string()
    }),
    // "" takes the unit off the out-of-service list; any other text is the reason.
    z.object({
      id: z.string().min(1),
      field: z.literal("outOfService"),
      value: z.string()
    }),
    z.object({
      id: z.string().min(1),
      field: z.literal("residualDestination"),
      value: z.enum(["", "Fleet", "Inventory"])
    })
  ]
);

export const shippingMethodValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  carrier: z.enum(["UPS", "FedEx", "USPS", "DHL", "Other"], {
    error: "Carrier is required"
  }),
  carrierAccountId: zfd.text(z.string().optional()),
  trackingUrl: zfd.text(z.string().optional())
});

export const splitValidator = z.object({
  documentId: z.string().min(1, { message: "Document ID is required" }),
  documentLineId: z
    .string()
    .min(1, { message: "Document Line ID is required" }),
  locationId: z.string().min(1, { message: "Location ID is required" }),
  quantity: zfd.numeric(z.number())
});

export const warehouseTransferStatusType = [
  "Draft",
  "To Ship and Receive",
  "To Ship",
  "To Receive",
  "Completed",
  "Cancelled"
] as const;

export function isWarehouseTransferLocked(
  status: string | null | undefined
): boolean {
  return warehouseTransferStatus.is("locked", status);
}

export type ReceiptSerialEntity = {
  id: string;
  index: number | undefined;
  hasSerial: boolean;
  createdAt?: string | null;
};

/**
 * Posting a serial-tracked receipt line consumes exactly one serial per index
 * in [0, receivedQuantity). Reducing the received quantity (orphaned indices
 * >= received) or editing a serial value (a duplicate at the same index) leaves
 * stale tracked entities behind. This is the single source of truth for both
 * sides of that invariant, so the post-time validation and the pre-post cleanup
 * can never disagree on which serials count:
 *   - `missingIndexes`  — required indices with no serial yet (post validation)
 *   - `surplusEntityIds` — orphan/duplicate entities to delete before posting,
 *     keeping, for each in-range index, a serial-bearing entity over a blank
 *     one, then the earliest-created.
 */
export function reconcileReceiptLineSerials(
  entities: ReceiptSerialEntity[],
  receivedQuantity: number
): { missingIndexes: number[]; surplusEntityIds: string[] } {
  const received = Math.max(0, receivedQuantity);

  const serializedIndexes = new Set(
    entities.filter((e) => e.hasSerial).map((e) => e.index)
  );
  const missingIndexes = Array.from(
    { length: received },
    (_, index) => index
  ).filter((index) => !serializedIndexes.has(index));

  const keptIndexes = new Set<number>();
  const surplusEntityIds: string[] = [];
  const ordered = [...entities].sort(
    (a, b) =>
      Number(b.hasSerial) - Number(a.hasSerial) ||
      (a.createdAt ?? "").localeCompare(b.createdAt ?? "")
  );
  for (const entity of ordered) {
    const index = entity.index;
    const inRange = typeof index === "number" && index >= 0 && index < received;
    if (inRange && !keptIndexes.has(index)) {
      keptIndexes.add(index);
    } else {
      surplusEntityIds.push(entity.id);
    }
  }

  return { missingIndexes, surplusEntityIds };
}

export type SerialBoxEntity = { id: string; hasHistory: boolean };

export type SerialBoxWrite =
  | { kind: "clear"; releaseIds: string[] }
  | { kind: "taken"; reason: "box" | "unit"; releaseIds: string[] }
  | { kind: "write"; targetId: string | undefined; releaseIds: string[] };

export function planSerialBoxWrite(args: {
  receiptLineId: string;
  index: number;
  serialNumber: string;
  box: SerialBoxEntity[];
  withSerial: (SerialBoxEntity & {
    attributes: Record<string, unknown>;
    /** Its `Receipt` is voided: the box it names no longer holds it. */
    onVoidedReceipt?: boolean;
  })[];
}): SerialBoxWrite {
  const boxIds = args.box.map((entity) => entity.id);
  if (!args.serialNumber.trim()) return { kind: "clear", releaseIds: boxIds };

  const isInThisBox = (attributes: Record<string, unknown>) =>
    attributes["Receipt Line"] === args.receiptLineId &&
    attributes["Receipt Line Index"] === args.index;

  if (args.withSerial.some((entity) => entity.hasHistory)) {
    return { kind: "taken", reason: "unit", releaseIds: boxIds };
  }

  // Only this box's record or one from a voided receipt can be taken over;
  // any other record with the serial belongs to another box or document (a
  // job's reserved serial).
  const elsewhere = args.withSerial.filter(
    (entity) => !entity.onVoidedReceipt && !isInThisBox(entity.attributes)
  );
  if (elsewhere.length > 0) {
    return {
      kind: "taken",
      reason: elsewhere.some(
        (entity) => "Receipt Line Index" in entity.attributes
      )
        ? "box"
        : "unit",
      releaseIds: boxIds
    };
  }

  const targetId =
    (
      args.withSerial.find((entity) => isInThisBox(entity.attributes)) ??
      args.withSerial[0]
    )?.id ?? args.box.find((entity) => !entity.hasHistory)?.id;

  return {
    kind: "write",
    targetId,
    releaseIds: boxIds.filter((id) => id !== targetId)
  };
}

export const warehouseTransferValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    transferId: zfd.text(z.string().optional()),
    fromLocationId: z.string().min(1, { message: "From Location is required" }),
    toLocationId: z.string().min(1, { message: "To Location is required" }),
    transferDate: zfd.text(z.string().optional()),
    expectedReceiptDate: zfd.text(z.string().optional()),
    notes: zfd.text(z.string().optional()),
    reference: zfd.text(z.string().optional())
  })
  .refine((data) => data.fromLocationId !== data.toLocationId, {
    message: "From and To locations must be different",
    path: ["toLocationId"]
  });

export const warehouseTransferLineValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    transferId: z.string().min(1, { message: "Transfer ID is required" }),
    itemId: z.string().min(1, { message: "Item is required" }),
    quantity: zfd.numeric(
      z.number().min(0.0001, { message: "Quantity must be greater than 0" })
    ),
    fromLocationId: z.string().min(1, { message: "From Location is required" }),
    fromStorageUnitId: zfd.text(z.string().optional()),
    toLocationId: z.string().min(1, { message: "To Location is required" }),
    toStorageUnitId: zfd.text(z.string().optional()),
    unitOfMeasureCode: zfd.text(z.string().optional()),
    notes: zfd.text(z.string().optional())
  })
  .refine((data) => data.fromLocationId !== data.toLocationId, {
    message: "From and To locations must be different",
    path: ["toLocationId"]
  });

export const stockTransferStatusType = [
  "Draft",
  "Released",
  "In Progress",
  "Completed"
] as const;

/**
 * The status a count must be in to move to `to`, and the refusal when it is
 * not. Confirm takes a Draft to Pending, reopen a Pending back to Draft; only
 * posting reaches Posted.
 */
export function inventoryCountStatusFrom(to: "Draft" | "Pending"): {
  status: "Draft" | "Pending";
  refusal: string;
} {
  return to === "Pending"
    ? { status: "Draft", refusal: "Only a draft count can be confirmed" }
    : { status: "Pending", refusal: "Only a pending count can be reopened" };
}

export function isStockTransferLocked(
  status: string | null | undefined
): boolean {
  return stockTransferStatus.is("locked", status);
}

export const SAME_STORAGE_UNIT_MESSAGE =
  "From and To can't be the same storage unit";

/**
 * A stock transfer line that moves stock onto the bin it came from. Two nulls
 * are the same place too: stock recorded against the location, not a bin.
 */
export function isSameStorageUnit(
  fromStorageUnitId: string | null | undefined,
  toStorageUnitId: string | null | undefined
): boolean {
  return (fromStorageUnitId || null) === (toStorageUnitId || null);
}

const stockTransferLinesInput = z
  .array(
    z
      .object({
        itemId: z.string().min(1, { message: "Item is required" }),
        fromStorageUnitId: z.string().nullish(),
        toStorageUnitId: z.string().nullish(),
        quantity: z.number().min(0).optional(),
        requiresSerialTracking: z.boolean().optional(),
        requiresBatchTracking: z.boolean().optional(),
        trackedEntityId: z.string().nullish()
      })
      .refine(
        (line) =>
          !isSameStorageUnit(line.fromStorageUnitId, line.toStorageUnitId),
        { message: SAME_STORAGE_UNIT_MESSAGE, path: ["toStorageUnitId"] }
      )
  )
  .min(1, { message: "At least one line is required" });

export const stockTransferValidator = z.object({
  id: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  lines: z.string().transform((val, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid JSON format for lines"
      });
      return z.NEVER;
    }
    const lines = stockTransferLinesInput.safeParse(parsed);
    if (!lines.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: lines.error.issues[0]?.message ?? "Invalid lines"
      });
      return z.NEVER;
    }
    return lines.data;
  }),
  // Create the transfer and pick every untracked line straight away.
  moveNow: zfd.checkbox({ trueValue: "true" })
});

export const stockTransferLineValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    stockTransferId: z.string().min(1, { message: "Pick list is required" }),
    itemId: z.string().min(1, { message: "Item is required" }),
    fromStorageUnitId: zfd.text(z.string().optional()),
    toStorageUnitId: zfd.text(z.string().optional()),
    quantity: zfd.numeric(
      z
        .number()
        .min(0, { message: "Quantity must be greater than or equal to 0" })
    ),
    requiresBatchTracking: zfd.text(
      z.string().transform((val) => val === "true")
    ),
    requiresSerialTracking: zfd.text(
      z.string().transform((val) => val === "true")
    )
  })
  .superRefine((data, ctx) => {
    // A serial number is a single unique unit — its quantity can never exceed 1.
    if (data.requiresSerialTracking && data.quantity > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quantity"],
        message: "Serial items can only have a quantity of 1"
      });
    }
    if (isSameStorageUnit(data.fromStorageUnitId, data.toStorageUnitId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["toStorageUnitId"],
        message: SAME_STORAGE_UNIT_MESSAGE
      });
    }
  });

export const stockTransferLineScanValidator = z.object({
  id: zfd.text(z.string().optional()),
  itemId: z.string().min(1, { message: "Item is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  stockTransferId: z.string().min(1, { message: "Stock transfer is required" }),
  trackedEntityId: z
    .string()
    .min(1, { message: "Tracked entity ID is required" }),
  // The picker sends the clamped pick quantity; the action forwards it to the
  // server function (serial always posts 1). The source bin is the line's own.
  quantity: z.number().positive({ message: "Quantity must be greater than 0" })
});

/**
 * Decide what a stock-transfer scan forwards to the post-stock-transfer server
 * function, or refuse the pick before invoking it. Pure so the route's parsing
 * is testable without the server function or the client graph — the server function
 * re-checks the same limits under a row lock (`resolvePick` in @carbon/utils).
 *   - A serial scan always moves one unit; a batch scan moves the picker's
 *     clamped quantity.
 *   - A line with no outstanding quantity (or a pick that exceeds it) is refused.
 */
export function resolveStockTransferPickForward(input: {
  transferType: "batch" | "serial";
  quantity: number;
  lineQuantity: number;
  pickedQuantity: number;
}): { ok: true; quantity: number } | { ok: false; message: string } {
  // Round like the server function's resolvePick does, so the pre-check and the
  // post-lock re-check cannot disagree about a residue pick.
  const pickQuantity = round(
    input.transferType === "batch" ? input.quantity : 1
  );
  const outstanding = round(
    round(input.lineQuantity) - round(input.pickedQuantity)
  );
  // Checked first, matching resolvePick's order, so the pre-check and the
  // server function name the same refusal for the same input.
  if (pickQuantity <= 0) {
    return { ok: false, message: "Enter a quantity to pick" };
  }
  if (equals(outstanding, 0) || outstanding < 0) {
    return { ok: false, message: "This line is already fully picked" };
  }
  // Two different refusals: nothing left to pick, versus more than is left.
  // One message for both told an operator with 2 outstanding that the line was
  // fully picked.
  if (!equals(pickQuantity, outstanding) && pickQuantity > outstanding) {
    return {
      ok: false,
      message: `Only ${outstanding} left to pick on this line`
    };
  }
  return { ok: true, quantity: pickQuantity };
}

export const pickingListStatusType = [
  "Draft",
  "In Progress",
  "Completed",
  "Partial",
  "Cancelled"
] as const;

export const pickingListLineStatusType = [
  "Pending",
  "Picked",
  "Short",
  "Cancelled"
] as const;

/**
 * A picking list locks once it is Completed, Partial, or Cancelled — all
 * terminal outcomes: no further picks or unpicks are allowed until it is
 * reopened (which requires the inventory `delete` permission, ERP-only).
 */
export function isPickingListLocked(
  status: string | null | undefined
): boolean {
  return pickingListStatus.is("locked", status);
}

/**
 * What finishing a picking list does, given its unresolved lines (neither
 * fully picked, cancelled nor marked Short) and the company's
 * incomplete-list policy: refuse (`error`), ask first (`warn`, until
 * acknowledged), or finish — Partial when anything was left or short.
 */
export function finishPickingList({
  unresolvedItemNames,
  hasShort,
  policy,
  acknowledged
}: {
  unresolvedItemNames: string[];
  hasShort: boolean;
  policy: string | null;
  acknowledged: boolean;
}):
  | { outcome: "refuse"; message: string }
  | { outcome: "ask" }
  | { outcome: "finish"; status: "Completed" | "Partial" } {
  if (unresolvedItemNames.length > 0) {
    if (policy === "error") {
      return {
        outcome: "refuse",
        message: `Can't finish — still unpicked: ${unresolvedItemNames.join(", ")}`
      };
    }
    if (!acknowledged) return { outcome: "ask" };
  }
  return {
    outcome: "finish",
    status:
      unresolvedItemNames.length === 0 && !hasShort ? "Completed" : "Partial"
  };
}

export const pickingListValidator = z.object({
  id: zfd.text(z.string().optional()),
  pickingListId: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  assignee: zfd.text(z.string().optional()),
  dueDate: zfd.text(z.string().optional()),
  notes: zfd.text(z.string().optional())
});

export const pickingListLineValidator = z.object({
  id: zfd.text(z.string().optional()),
  pickingListId: z.string().min(1),
  jobId: z.string().min(1),
  jobMaterialId: z.string().min(1),
  jobOperationId: zfd.text(z.string().optional()),
  itemId: z.string().min(1),
  quantityToPick: zfd.numeric(z.number().min(0.0001)),
  storageUnitId: zfd.text(z.string().optional())
});

export const pickingListLineTrackedEntityValidator = z.object({
  pickingListLineId: z.string().min(1),
  trackedEntityId: z.string().min(1),
  quantity: zfd.numeric(z.number().min(0.0001))
});

export const generatePickingListValidator = z.object({
  locationId: z.string().min(1, { message: "Location is required" }),
  jobOperationIds: z.array(z.string().min(1)).min(1, {
    message: "Select at least one operation"
  }),
  assignee: zfd.text(z.string().optional()),
  dueDate: zfd.text(z.string().optional())
});

export const pickQuantityValidator = z.object({
  pickingListLineId: z.string().min(1),
  quantity: zfd.numeric(z.number().min(0)),
  markShort: zfd.text(z.string().optional())
});

// -----------------------------------------------------------------------------
// Storage Rules — predicate rules evaluated on warehouse/MES transaction
// surfaces (receipt, shipment, pick, place, …). Sibling feature to sales rules
// (`~/modules/sales`, sales-document surfaces); both share the engine and the
// AST schema in @carbon/utils.
// -----------------------------------------------------------------------------
export const storageRuleSeverities = RULE_SEVERITIES;

export const storageRuleValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    name: z.string().trim().min(1, { message: "Name is required" }).max(120),
    description: zfd.text(z.string().optional()),
    message: z.string().min(1, { message: "Message is required" }).max(500),
    severity: z.enum(storageRuleSeverities),
    targetType: z.enum(TARGET_TYPES),
    // Broadcast gate for workCenter rules. Item-target storage rules ignore
    // this and use the filteredItem* fields instead (empty = all items).
    appliesToAll: zfd.checkbox(),
    filteredItemTypes: zfd.repeatableOfType(z.string()).optional(),
    filteredItemGroupIds: zfd.repeatableOfType(z.string()).optional(),
    filteredItemMatchAll: zfd.checkbox(),
    active: zfd.checkbox(),
    surfaces: zfd
      .repeatableOfType(z.enum(TRANSACTION_SURFACES))
      .refine((arr) => arr.length >= 1, {
        message: "Pick at least one surface"
      }),
    conditionAst: conditionAstFormField
  })
  .superRefine((val, ctx) => {
    // Reject any surface that isn't valid for the chosen targetType. Schema
    // enforcement only — DB has no CHECK; UI also filters the picker.
    const allowed = new Set<string>(SURFACES_BY_TARGET_TYPE[val.targetType]);
    for (let i = 0; i < val.surfaces.length; i++) {
      const s = val.surfaces[i]!;
      if (!allowed.has(s)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["surfaces", i],
          message: `Surface "${s}" not valid for ${val.targetType} rules`
        });
      }
    }

    // Reject conditions on a registry field whose context the evaluator won't
    // populate for every selected surface (else it resolves undefined → false
    // "X is required"). Unknown paths are left to runtime presence handling.
    val.conditionAst.conditions.forEach((c, i) => {
      const def = getFieldDef(c.field);
      if (def && !isFieldAvailableOnSurfaces(def, val.surfaces)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["conditionAst", "conditions", i, "field"],
          message: `"${def.label}" isn't available on the selected surface(s)`
        });
      }
    });
  });

/**
 * Storage Types, which Parts opened before storageType moved here: its page or
 * the writer it keeps (`alsoWrittenBy`). A literal, so the MCP manifest can read it.
 */
export const storageTypesGate = <L extends GateLevel>(level: L) =>
  [{ "inventory.storageTypes": level }, { "parts.parts": level }] as const;

// ---------------------------------------------------------------------------
// Receipt serial import: a supplier file of one serial per row, planned onto a
// Draft purchase order receipt and staged on its lines as one write. The plan
// is pure: the service reads the state, the operation signs what it plans.
// ---------------------------------------------------------------------------

/** The largest import file the server reads, as the upload allows. */
export const RECEIPT_SERIAL_IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/** For each field, the header of the CSV column that fills it. */
export const receiptSerialImportMappingValidator = z.object({
  partNumber: z.string().trim().min(1),
  serialNumber: z.string().trim().min(1),
  expirationDate: z.string().trim().min(1).optional()
});
export type ReceiptSerialImportMapping = z.infer<
  typeof receiptSerialImportMappingValidator
>;

export const previewReceiptSerialImportValidator = z.object({
  receiptId: z.string().min(1),
  filePath: z.string().min(1),
  mapping: receiptSerialImportMappingValidator
});

export const applyReceiptSerialImportValidator =
  previewReceiptSerialImportValidator.extend({
    confirmation: z.string().min(1).max(4096)
  });

/** An upload of the company's import folder: `<companyId>/imports/<id>.csv`. */
export function isReceiptSerialImportPath(companyId: string, path: string) {
  const prefix = `${companyId}/imports/`;
  return (
    !!companyId &&
    path.startsWith(prefix) &&
    /^[A-Za-z0-9_-]+\.csv$/.test(path.slice(prefix.length))
  );
}

/** One problem. `line` is the physical line its record starts on (the header
 *  is 1); null for a problem of the whole file or of a receipt line. */
export type ReceiptSerialImportIssue = {
  line: number | null;
  partNumber: string | null;
  serialNumber: string | null;
  message: string;
};

export type ReceiptSerialImportUnit = {
  index: number;
  serialNumber: string;
  expirationDate: string | null;
  /** entered: on the draft, not in the file. matched: in the file and already
   *  on this draft, where it stays. new: staged by the import. */
  origin: "entered" | "matched" | "new";
};

/** One receipt line of a purchase order line, before and after the import. */
export type ReceiptSerialImportSplit = {
  receiptLineId: string;
  storageUnitId: string | null;
  unitPrice: number;
  currentQuantity: number;
  proposedQuantity: number;
  enteredCount: number;
  matchedCount: number;
  newCount: number;
  /** Positions below the proposed quantity with no serial after the import:
   *  Post refuses the receipt until they are filled. */
  emptyIndexes: number[];
  units: ReceiptSerialImportUnit[];
};

/** A purchase order line the file reaches, in inventory units. */
export type ReceiptSerialImportLine = {
  purchaseOrderLineId: string;
  itemId: string;
  partNumber: string;
  openQuantity: number;
  currentQuantity: number;
  proposedQuantity: number;
  remainingOpen: number;
  splits: ReceiptSerialImportSplit[];
};

/** Something else on the receipt that posts with it. */
export type ReceiptSerialImportAlsoPosting =
  | {
      type: "line";
      receiptLineId: string;
      itemId: string;
      partNumber: string;
      receivedQuantity: number;
    }
  | { type: "fixedAsset"; fixedAssetLineId: string; serialNumber: string };

export type ReceiptSerialImportPreview =
  | {
      status: "invalid";
      headers: string[];
      rowCount: number;
      issues: ReceiptSerialImportIssue[];
    }
  | {
      status: "ready";
      headers: string[];
      rowCount: number;
      lines: ReceiptSerialImportLine[];
      alsoPosting: ReceiptSerialImportAlsoPosting[];
      /** Apply changes a received quantity, so it needs Edit on receipts. */
      changesQuantity: boolean;
      /** Send back unchanged to apply exactly this preview. */
      confirmation: string;
    };

export type ReceiptSerialImportApplied =
  | {
      status: "applied";
      receiptId: string;
      staged: number;
      lines: { receiptLineId: string; receivedQuantity: number }[];
    }
  | {
      /** The confirmed result is already on the draft: nothing was written. */
      status: "unchanged";
      receiptId: string;
      lines: { receiptLineId: string; receivedQuantity: number }[];
    }
  | {
      /** The draft, file or order changed since the preview: nothing was
       *  written. Show this preview; applying it takes another click. */
      status: "stale";
      preview: ReceiptSerialImportPreview;
    };

/** A data row of the file, cells trimmed; "" where a cell is empty. */
export type ReceiptSerialImportRow = {
  line: number;
  partNumber: string;
  serialNumber: string;
  expirationDate: string;
};

export type ReceiptSerialImportFile = {
  headers: string[];
  rowCount: number;
  rows: ReceiptSerialImportRow[];
  issues: ReceiptSerialImportIssue[];
};

/**
 * Reads the records of an import file (`parseCsvLines` output) by the
 * mapping. A file that cannot be read, an empty or header-only file and a
 * mapping that names a missing, repeated or shared header are problems of
 * the whole file. A row with the wrong number of cells or a blank part or
 * serial is a problem of its line and is left out of `rows`.
 */
export function readReceiptSerialImportFile(
  parsed: {
    lines: { line: number; cells: string[] }[];
    errors: { message: string; code?: string }[];
  },
  mapping: ReceiptSerialImportMapping
): ReceiptSerialImportFile {
  const fileIssue = (message: string): ReceiptSerialImportIssue => ({
    line: null,
    partNumber: null,
    serialNumber: null,
    message
  });
  const [header, ...body] = parsed.lines;
  const headers = header?.cells ?? [];
  // A file of one column or one row gives the parser too little to guess
  // the delimiter; it reads it as commas, which the mapping then checks.
  const errors = parsed.errors.filter(
    (error) => error.code !== "UndetectableDelimiter"
  );
  if (errors.length > 0) {
    return {
      headers,
      rowCount: body.length,
      rows: [],
      issues: errors.map((error) =>
        fileIssue(`The file cannot be read: ${error.message}`)
      )
    };
  }
  if (!header) {
    return {
      headers,
      rowCount: 0,
      rows: [],
      issues: [fileIssue("The file is empty")]
    };
  }

  const issues: ReceiptSerialImportIssue[] = [];
  if (body.length === 0) issues.push(fileIssue("The file has no rows"));

  const fields = [
    ["partNumber", "Part Number"],
    ["serialNumber", "Serial Number"],
    ["expirationDate", "Expiration Date"]
  ] as const;
  const columns: Partial<Record<(typeof fields)[number][0], number>> = {};
  const used = new Map<string, string>();
  for (const [field, label] of fields) {
    const name = mapping[field];
    if (name === undefined) continue;
    const at = headers.flatMap((cell, index) => (cell === name ? [index] : []));
    if (used.has(name)) {
      issues.push(
        fileIssue(
          `The column "${name}" is mapped to both ${used.get(name)} and ${label}`
        )
      );
    } else if (at.length === 0) {
      issues.push(fileIssue(`The file has no column "${name}" for ${label}`));
    } else if (at.length > 1) {
      issues.push(
        fileIssue(
          `The file has more than one column "${name}"; rename one and map it again`
        )
      );
    } else {
      columns[field] = at[0];
    }
    used.set(name, label);
  }
  if (issues.length > 0) {
    return { headers, rowCount: body.length, rows: [], issues };
  }

  const rows: ReceiptSerialImportRow[] = [];
  const cell = (cells: string[], at: number | undefined) =>
    at === undefined ? "" : (cells[at] ?? "");
  for (const { line, cells } of body) {
    const partNumber = cell(cells, columns.partNumber);
    const serialNumber = cell(cells, columns.serialNumber);
    const rowIssue = (message: string) =>
      issues.push({
        line,
        partNumber: partNumber || null,
        serialNumber: serialNumber || null,
        message
      });
    if (cells.length !== headers.length) {
      rowIssue(
        `The row has ${cells.length} cells and the header has ${headers.length}`
      );
      continue;
    }
    if (!partNumber) {
      rowIssue("Part Number is required");
      continue;
    }
    if (!serialNumber) {
      rowIssue("Serial Number is required");
      continue;
    }
    rows.push({
      line,
      partNumber,
      serialNumber,
      expirationDate: cell(cells, columns.expirationDate)
    });
  }
  return { headers, rowCount: body.length, rows, issues };
}

export type ReceiptSerialImportShelfLifeMode =
  | "Fixed Duration"
  | "Calculated"
  | "Set on Receipt";

/**
 * What the planner decides on, read by the service. Everything here is part
 * of the before-state a confirmation binds: a change to any of it makes an
 * earlier preview stale.
 */
export type ReceiptSerialImportState = {
  receipt: {
    id: string;
    status: string;
    sourceDocument: string | null;
    sourceDocumentId: string | null;
    locationId: string | null;
    supplierId: string | null;
    postingDate: string | null;
  };
  purchaseOrder: {
    id: string;
    status: string;
    purchaseOrderType: string;
  } | null;
  lines: {
    id: string;
    itemId: string;
    lineId: string | null;
    receivedQuantity: number;
    outstandingQuantity: number;
    orderQuantity: number;
    conversionFactor: number | null;
    unitPrice: number;
    storageUnitId: string | null;
    storageUnitName: string | null;
    locationId: string | null;
    requiresSerialTracking: boolean;
    requiresBatchTracking: boolean;
    requiresInspection: boolean;
    createdAt: string;
  }[];
  purchaseOrderLines: {
    id: string;
    purchaseOrderId: string;
    itemId: string | null;
    purchaseOrderLineType: string;
    purchaseQuantity: number | null;
    quantityReceived: number | null;
    conversionFactor: number | null;
    receivedComplete: boolean;
    sortOrder: number;
    createdAt: string;
  }[];
  items: {
    id: string;
    readableId: string;
    readableIdWithRevision: string | null;
    itemTrackingType: string;
    shelfLifeMode: ReceiptSerialImportShelfLifeMode | null;
    /** `resolve_shelf_life_start_for_receipt` for this receipt today. */
    resolvedExpirationDate: string | null;
    batchPropertyIds: string[];
  }[];
  /** The serial units whose `Receipt` is this receipt. */
  units: {
    id: string;
    serialNumber: string | null;
    itemId: string | null;
    receiptLineId: string | null;
    /** The `Receipt Line Index` attribute as stored. */
    index: unknown;
    expirationDate: string | null;
    /** The item's batch property values the unit carries. */
    properties: Record<string, unknown>;
    /** Stock movements outside a voided receipt and its inspection. */
    hasLiveHistory: boolean;
  }[];
  /** For each identity in the file, the units of that item and serial that
   *  are not on this receipt. */
  claims: {
    itemId: string;
    serialNumber: string;
    candidates: {
      id: string;
      receiptId: string | null;
      onVoidedReceipt: boolean;
      hasLiveHistory: boolean;
    }[];
  }[];
  fixedAssetLines: {
    id: string;
    received: boolean;
    serialNumber: string | null;
  }[];
};

/** A unit the import writes: a new record, or one from a voided receipt. */
export type ReceiptSerialImportWrite = {
  /** The unit taken over from a voided receipt; null for a new record. */
  entityId: string | null;
  receiptLineId: string;
  itemId: string;
  index: number;
  serialNumber: string;
  expirationDate: string | null;
  properties: Record<string, unknown>;
};

export type ReceiptSerialImportPlan = {
  issues: ReceiptSerialImportIssue[];
  lines: ReceiptSerialImportLine[];
  alsoPosting: ReceiptSerialImportAlsoPosting[];
  units: ReceiptSerialImportWrite[];
  quantities: { receiptLineId: string; receivedQuantity: number }[];
  changesQuantity: boolean;
};

const STOCKED_PURCHASE_LINE_TYPES = new Set([
  "Part",
  "Material",
  "Tool",
  "Consumable",
  "Fixture"
]);
const CLOSED_PURCHASE_ORDER_STATUSES = new Set(["Closed", "Completed"]);

/** A serial's identity: the item it is of and its number as written. */
export const serialIdentityKey = (itemId: string, serialNumber: string) =>
  JSON.stringify([itemId, serialNumber]);

/** A stored position, or null when it is not a whole number from 0. */
function positionOf(index: unknown): number | null {
  return typeof index === "number" && Number.isInteger(index) && index >= 0
    ? index
    : null;
}

/** A real calendar date written YYYY-MM-DD, or null. */
function calendarDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number) as [
    number,
    number,
    number
  ];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!
    ? value
    : null;
}

const byOrder =
  <T>(...keys: ((value: T) => string | number)[]) =>
  (a: T, b: T) => {
    for (const key of keys) {
      const x = key(a);
      const y = key(b);
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  };

/**
 * Plans an import file onto a Draft purchase order receipt.
 *
 * 1. Each row's part resolves to an item on the receipt by its
 *    revision-qualified number, or by a base number only one of them has.
 *    A repeated item and serial is refused, aliases included.
 * 2. A row whose unit is already on this receipt is a match: it stays where
 *    it is and counts once. Other units of the item and serial refuse the row
 *    unless the only one is from a voided receipt with no other history,
 *    which the row takes over.
 * 3. New units go in file order to the lowest free position of the first
 *    split (purchase order lines by sort order, creation, id; their receipt
 *    lines by creation, id) whose outstanding quantity and order balance take
 *    them. A split that gains units receives its highest position plus one;
 *    the rest keep their quantities.
 *
 * Every problem it can determine is in `issues`; with any, nothing is to be
 * written.
 */
export function planReceiptSerialImport(
  file: ReceiptSerialImportFile,
  state: ReceiptSerialImportState
): ReceiptSerialImportPlan {
  const issues: ReceiptSerialImportIssue[] = [...file.issues];
  const lineIssue = (message: string) =>
    issues.push({ line: null, partNumber: null, serialNumber: null, message });
  const rowIssue = (row: ReceiptSerialImportRow, message: string) =>
    issues.push({
      line: row.line,
      partNumber: row.partNumber,
      serialNumber: row.serialNumber,
      message
    });

  const itemsById = new Map(state.items.map((item) => [item.id, item]));
  const partNumberOf = (itemId: string) => {
    const item = itemsById.get(itemId);
    return item?.readableIdWithRevision ?? item?.readableId ?? itemId;
  };
  const purchaseOrderLines = new Map(
    state.purchaseOrderLines.map((line) => [line.id, line])
  );
  const receiptLines = new Map(state.lines.map((line) => [line.id, line]));
  const isOutsideProcessing =
    state.purchaseOrder?.purchaseOrderType === "Outside Processing";
  const orderClosed = CLOSED_PURCHASE_ORDER_STATUSES.has(
    state.purchaseOrder?.status ?? ""
  );

  // Why a receipt line cannot take serials from a file, or null when it can.
  const ineligible = (line: ReceiptSerialImportState["lines"][number]) => {
    const orderLine = line.lineId ? purchaseOrderLines.get(line.lineId) : null;
    const item = itemsById.get(line.itemId);
    if (isOutsideProcessing) {
      return "is an outside processing line, which is received without serials";
    }
    if (!line.requiresSerialTracking) {
      return item?.itemTrackingType === "Batch" || line.requiresBatchTracking
        ? "is batch tracked, not serial tracked"
        : "is not serial tracked";
    }
    if (!orderLine) return "is not linked to a purchase order line";
    if (orderLine.purchaseOrderId !== state.receipt.sourceDocumentId) {
      return "is linked to a line of another purchase order";
    }
    if (orderLine.itemId !== line.itemId) {
      return "is linked to a purchase order line for another part";
    }
    if (!STOCKED_PURCHASE_LINE_TYPES.has(orderLine.purchaseOrderLineType)) {
      return `is a ${orderLine.purchaseOrderLineType} line`;
    }
    if (orderClosed || orderLine.receivedComplete) {
      return "is on a closed purchase order line";
    }
    if (
      line.orderQuantity <= 0 ||
      line.outstandingQuantity <= 0 ||
      line.receivedQuantity < 0 ||
      (orderLine.purchaseQuantity ?? 0) <= 0
    ) {
      return "has no positive quantity to receive";
    }
    return null;
  };

  // Units on the draft by line, and the positions each line's units hold.
  const unitItemId = (unit: ReceiptSerialImportState["units"][number]) =>
    unit.itemId;
  const unitsOnLine = new Map<string, ReceiptSerialImportState["units"]>();
  for (const unit of state.units) {
    if (!unit.receiptLineId) continue;
    const list = unitsOnLine.get(unit.receiptLineId) ?? [];
    list.push(unit);
    unitsOnLine.set(unit.receiptLineId, list);
  }
  // A line whose units hold positions the import cannot reason about.
  const unreadableLine = (lineId: string): string | null => {
    const line = receiptLines.get(lineId);
    if (!line) return null;
    const seen = new Set<number>();
    for (const unit of unitsOnLine.get(lineId) ?? []) {
      const index = positionOf(unit.index);
      if (index === null) return "has a serial with no valid position";
      if (!unit.serialNumber?.trim()) return "has a box with no serial";
      if (unit.itemId !== line.itemId) {
        return unit.itemId
          ? "has a serial of another part"
          : "has a serial of no known part";
      }
      if (seen.has(index)) return "has two serials in one position";
      if (index >= line.receivedQuantity) {
        return "has a serial beyond its received quantity";
      }
      seen.add(index);
    }
    return null;
  };

  // 1. Parts to items, among the receipt's items.
  const receiptItems = [
    ...new Set(state.lines.map((line) => line.itemId))
  ].flatMap((id) => itemsById.get(id) ?? []);
  const resolve = (partNumber: string): string | string[] | null => {
    const qualified = receiptItems.filter(
      (item) => item.readableIdWithRevision === partNumber
    );
    if (qualified.length === 1) return qualified[0]!.id;
    const base = receiptItems.filter((item) => item.readableId === partNumber);
    if (base.length === 1) return base[0]!.id;
    if (qualified.length + base.length > 1) {
      return [...qualified, ...base].map(
        (item) => item.readableIdWithRevision ?? item.readableId
      );
    }
    return null;
  };

  const claims = new Map(
    state.claims.map((claim) => [
      serialIdentityKey(claim.itemId, claim.serialNumber),
      claim.candidates
    ])
  );
  const onReceipt = new Map<string, ReceiptSerialImportState["units"]>();
  for (const unit of state.units) {
    const itemId = unitItemId(unit);
    if (!itemId || unit.serialNumber === null) continue;
    const key = serialIdentityKey(itemId, unit.serialNumber);
    onReceipt.set(key, [...(onReceipt.get(key) ?? []), unit]);
  }

  type Accepted = {
    row: ReceiptSerialImportRow;
    itemId: string;
    expirationDate: string | null;
    match: ReceiptSerialImportState["units"][number] | null;
    reuseId: string | null;
  };
  const accepted: Accepted[] = [];
  const firstLineOf = new Map<string, number>();
  const reportedLines = new Set<string>();

  for (const row of file.rows) {
    const resolved = resolve(row.partNumber);
    if (resolved === null) {
      rowIssue(row, `Part ${row.partNumber} is not on this receipt`);
      continue;
    }
    if (Array.isArray(resolved)) {
      rowIssue(
        row,
        `Part ${row.partNumber} matches more than one revision on this receipt (${resolved.join(", ")}); use the revision's number`
      );
      continue;
    }
    const itemId = resolved;
    const item = itemsById.get(itemId)!;
    const key = serialIdentityKey(itemId, row.serialNumber);
    const first = firstLineOf.get(key);
    if (first !== undefined) {
      rowIssue(
        row,
        `Serial ${row.serialNumber} is already on line ${first} of the file`
      );
      continue;
    }
    firstLineOf.set(key, row.line);

    // 2. An existing unit on this receipt.
    const matches = onReceipt.get(key) ?? [];
    if (matches.length > 1) {
      rowIssue(
        row,
        `Serial ${row.serialNumber} is on this receipt more than once`
      );
      continue;
    }
    const match = matches[0] ?? null;
    if (match) {
      const problem = match.receiptLineId
        ? unreadableLine(match.receiptLineId)
        : "is not on a line of this receipt";
      const matchLine = match.receiptLineId
        ? receiptLines.get(match.receiptLineId)
        : undefined;
      const reason =
        problem ?? (matchLine ? ineligible(matchLine) : "no longer exists");
      if (reason) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} is on a receipt line that ${reason}`
        );
        continue;
      }
      if (match.hasLiveHistory) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} already belongs to a unit with stock history`
        );
        continue;
      }
    }

    // Dates.
    let expirationDate: string | null = null;
    if (row.expirationDate !== "") {
      if (item.shelfLifeMode !== "Set on Receipt") {
        rowIssue(
          row,
          `Part ${row.partNumber} takes no expiration date on receipt`
        );
        continue;
      }
      expirationDate = calendarDate(row.expirationDate);
      if (!expirationDate) {
        rowIssue(
          row,
          `Expiration Date "${row.expirationDate}" is not a date written YYYY-MM-DD`
        );
        continue;
      }
      if (match && match.expirationDate !== expirationDate) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} is on this receipt with expiration date ${match.expirationDate ?? "none"}`
        );
        continue;
      }
    } else if (match) {
      expirationDate = match.expirationDate;
    } else if (item.shelfLifeMode === "Set on Receipt") {
      rowIssue(row, `Expiration Date is required for part ${row.partNumber}`);
      continue;
    } else if (item.shelfLifeMode === "Fixed Duration") {
      expirationDate = item.resolvedExpirationDate;
    }

    // Units of the item and serial elsewhere.
    // A match keeps its own unit, but another live unit of the same serial
    // still makes the serial ambiguous; only a new unit may take one over.
    let reuseId: string | null = null;
    {
      const others = (claims.get(key) ?? []).filter(
        (unit) => !match || unit.hasLiveHistory || !unit.onVoidedReceipt
      );
      if (others.some((unit) => unit.hasLiveHistory)) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} already belongs to a unit with stock history`
        );
        continue;
      }
      if (others.length > 1) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} matches more than one existing unit`
        );
        continue;
      }
      const other = others[0];
      if (other && !other.onVoidedReceipt) {
        rowIssue(
          row,
          other.receiptId
            ? `Serial ${row.serialNumber} is on another receipt`
            : `Serial ${row.serialNumber} is reserved by another document`
        );
        continue;
      }
      reuseId = match ? null : (other?.id ?? null);
    }

    accepted.push({ row, itemId, expirationDate, match, reuseId });
  }

  // 3. Splits that can take new units, per item, in allocation order.
  type Split = {
    line: ReceiptSerialImportState["lines"][number];
    occupied: Set<number>;
    highest: number;
    added: number;
  };
  const splits = new Map<string, Split>();
  const splitOf = (lineId: string): Split => {
    let split = splits.get(lineId);
    if (!split) {
      const line = receiptLines.get(lineId)!;
      const occupied = new Set(
        (unitsOnLine.get(lineId) ?? []).flatMap((unit) => {
          const index = positionOf(unit.index);
          return index === null ? [] : [index];
        })
      );
      split = { line, occupied, highest: Math.max(-1, ...occupied), added: 0 };
      splits.set(lineId, split);
    }
    return split;
  };
  // A split the file adds to receives up to its highest filled box; any
  // other keeps the quantity the receiver gave it.
  const finalQuantity = (line: ReceiptSerialImportState["lines"][number]) => {
    const split = splits.get(line.id);
    return split && split.added > 0 ? split.highest + 1 : line.receivedQuantity;
  };
  const siblingsOf = (orderLineId: string) =>
    state.lines
      .filter((line) => line.lineId === orderLineId)
      .sort(
        byOrder(
          (line) => line.createdAt,
          (line) => line.id
        )
      );
  // The delivery against the order line's open balance. A split the file
  // has not reached does not count here: a row goes where the allocation
  // order puts it, and a sibling's own quantity is checked on the whole
  // proposal below, so the receiver decides which one changes.
  const orderLineFits = (
    orderLineId: string,
    changed: Split,
    quantity: number
  ) => {
    const orderLine = purchaseOrderLines.get(orderLineId)!;
    const factor = orderLine.conversionFactor || 1;
    const incoming = siblingsOf(orderLineId).reduce((sum, line) => {
      if (line.id === changed.line.id) return sum + quantity;
      return (splits.get(line.id)?.added ?? 0) > 0
        ? sum + finalQuantity(line)
        : sum;
    }, 0);
    return (
      incoming / factor + (orderLine.quantityReceived ?? 0) <=
      (orderLine.purchaseQuantity ?? 0) + EPSILON
    );
  };

  // The same, with every sibling's quantity: the first row that puts the
  // order line over is the one the receiver is told about.
  const proposalFits = (
    orderLineId: string,
    changed: Split,
    quantity: number
  ) => {
    const orderLine = purchaseOrderLines.get(orderLineId)!;
    const factor = orderLine.conversionFactor || 1;
    const incoming = siblingsOf(orderLineId).reduce(
      (sum, line) =>
        sum + (line.id === changed.line.id ? quantity : finalQuantity(line)),
      0
    );
    return (
      incoming / factor + (orderLine.quantityReceived ?? 0) <=
      (orderLine.purchaseQuantity ?? 0) + EPSILON
    );
  };
  const overflowRows = new Map<string, ReceiptSerialImportRow[]>();
  const describeLine = (line: ReceiptSerialImportState["lines"][number]) =>
    `the line ${line.storageUnitName ? `in ${line.storageUnitName}` : "with no storage unit"} already receives ${round(line.receivedQuantity)}`;

  const candidatesByItem = new Map<string, string[]>();
  const candidateOrderLines = (itemId: string): string[] => {
    const cached = candidatesByItem.get(itemId);
    if (cached) return cached;
    const lines = state.lines.filter((line) => line.itemId === itemId);
    const eligible = lines.filter((line) => ineligible(line) === null);
    if (eligible.length === 0 && lines.length > 0) {
      const reason = ineligible(lines[0]!)!;
      const key = `ineligible:${itemId}`;
      if (!reportedLines.has(key)) {
        reportedLines.add(key);
        lineIssue(
          `The receipt line for part ${partNumberOf(itemId)} ${reason}`
        );
      }
    }
    const orderLineIds = [...new Set(eligible.map((line) => line.lineId!))]
      .filter((orderLineId) => {
        const orderLine = purchaseOrderLines.get(orderLineId)!;
        const factor = orderLine.conversionFactor ?? 1;
        const consistent = siblingsOf(orderLineId).every(
          (line) =>
            (line.conversionFactor ?? 1) > 0 &&
            equals(line.conversionFactor ?? 1, factor)
        );
        if (!consistent || factor <= 0) {
          const key = `factor:${orderLineId}`;
          if (!reportedLines.has(key)) {
            reportedLines.add(key);
            lineIssue(
              `The receipt lines for part ${partNumberOf(itemId)} do not share the purchase order line's unit conversion`
            );
          }
          return false;
        }
        const problems = siblingsOf(orderLineId).flatMap((line) => {
          const problem = unreadableLine(line.id);
          return problem ? [problem] : [];
        });
        if (problems.length > 0) {
          const key = `positions:${orderLineId}`;
          if (!reportedLines.has(key)) {
            reportedLines.add(key);
            lineIssue(
              `The receipt line for part ${partNumberOf(itemId)} ${problems[0]}; clear that box on the receipt and preview again`
            );
          }
          return false;
        }
        return true;
      })
      .sort(
        byOrder(
          (id) => purchaseOrderLines.get(id)!.sortOrder,
          (id) => purchaseOrderLines.get(id)!.createdAt,
          (id) => id
        )
      );
    candidatesByItem.set(itemId, orderLineIds);
    return orderLineIds;
  };

  const units: ReceiptSerialImportWrite[] = [];
  const placed = new Map<string, ReceiptSerialImportUnit[]>();
  const place = (lineId: string, unit: ReceiptSerialImportUnit) =>
    placed.set(lineId, [...(placed.get(lineId) ?? []), unit]);
  const touchedOrderLines = new Set<string>();

  for (const entry of accepted) {
    const { row, itemId, expirationDate, match } = entry;
    if (match) {
      const line = receiptLines.get(match.receiptLineId!)!;
      if (line.lineId) touchedOrderLines.add(line.lineId);
      place(line.id, {
        index: positionOf(match.index)!,
        serialNumber: row.serialNumber,
        expirationDate,
        origin: "matched"
      });
      continue;
    }
    const orderLineIds = candidateOrderLines(itemId);
    if (orderLineIds.length === 0) {
      if (
        state.lines.some(
          (line) => line.itemId === itemId && ineligible(line) === null
        )
      ) {
        rowIssue(
          row,
          `Part ${row.partNumber} cannot be received from this file`
        );
      } else {
        rowIssue(
          row,
          `Part ${row.partNumber} has no receipt line that takes serials`
        );
      }
      continue;
    }
    let target: { split: Split; index: number } | null = null;
    for (const orderLineId of orderLineIds) {
      const eligibleSplits = siblingsOf(orderLineId).filter(
        (line) => ineligible(line) === null
      );
      for (const line of eligibleSplits) {
        const split = splitOf(line.id);
        let index = 0;
        while (split.occupied.has(index)) index++;
        const quantity = Math.max(split.highest, index) + 1;
        if (quantity > line.outstandingQuantity + EPSILON) continue;
        if (!orderLineFits(orderLineId, split, quantity)) continue;
        target = { split, index };
        break;
      }
      if (target) break;
    }
    if (!target) {
      const busy = orderLineIds.flatMap((orderLineId) =>
        siblingsOf(orderLineId).filter(
          (line) =>
            !(splits.get(line.id)?.added ?? 0) &&
            line.receivedQuantity > 0 &&
            !(unitsOnLine.get(line.id)?.length ?? 0)
        )
      );
      rowIssue(
        row,
        busy.length > 0
          ? `No open quantity is left for part ${row.partNumber}: another line of this receipt already receives ${round(busy.reduce((sum, line) => sum + line.receivedQuantity, 0))} of it. Adjust the draft and preview again`
          : `No open quantity is left for part ${row.partNumber} on this purchase order`
      );
      continue;
    }
    const { split, index } = target;
    const orderLineId = split.line.lineId!;
    // A row that raises its split's quantity while the order line is over
    // is one the receiver must remove or move; one filling an empty box
    // below the split's quantity adds nothing.
    const raised = Math.max(split.highest, index) + 1;
    if (
      raised > finalQuantity(split.line) + EPSILON &&
      !proposalFits(orderLineId, split, raised)
    ) {
      overflowRows.set(orderLineId, [
        ...(overflowRows.get(orderLineId) ?? []),
        row
      ]);
    }
    split.occupied.add(index);
    split.highest = Math.max(split.highest, index);
    split.added++;
    if (split.line.lineId) touchedOrderLines.add(split.line.lineId);
    const item = itemsById.get(itemId)!;
    const shared = [...(unitsOnLine.get(split.line.id) ?? [])].sort(
      byOrder(
        (unit) => positionOf(unit.index) ?? Number.MAX_SAFE_INTEGER,
        (unit) => unit.id
      )
    )[0];
    const properties = Object.fromEntries(
      Object.entries(shared?.properties ?? {}).filter(([id]) =>
        item.batchPropertyIds.includes(id)
      )
    );
    units.push({
      entityId: entry.reuseId,
      receiptLineId: split.line.id,
      itemId,
      index,
      serialNumber: row.serialNumber,
      expirationDate,
      properties
    });
    place(split.line.id, {
      index,
      serialNumber: row.serialNumber,
      expirationDate,
      origin: "new"
    });
  }

  // The whole proposal against each order line it reaches.
  for (const orderLineId of touchedOrderLines) {
    const orderLine = purchaseOrderLines.get(orderLineId);
    if (!orderLine) continue;
    const siblings = siblingsOf(orderLineId);
    const factor = orderLine.conversionFactor || 1;
    const incoming = siblings.reduce(
      (sum, line) => sum + finalQuantity(line),
      0
    );
    const excess =
      incoming / factor +
      (orderLine.quantityReceived ?? 0) -
      (orderLine.purchaseQuantity ?? 0);
    if (excess > EPSILON) {
      const part = partNumberOf(orderLine.itemId ?? "");
      const over = round(excess * factor);
      const untouched = siblings.filter(
        (line) => !placed.has(line.id) && line.receivedQuantity > 0
      );
      const which =
        untouched.length > 0
          ? `: ${untouched.map(describeLine).join(", ")}. Adjust that line or the file and preview again`
          : "; adjust the draft and preview again";
      const rows = overflowRows.get(orderLineId) ?? [];
      for (const row of rows) {
        rowIssue(
          row,
          `Serial ${row.serialNumber} goes over part ${part}'s purchase order line (${over} over in all)${which}`
        );
      }
      if (rows.length === 0) {
        lineIssue(
          `Part ${part} would be received ${over} over its purchase order line${which}`
        );
      }
    }
  }

  // The summary.
  const lines: ReceiptSerialImportLine[] = [...touchedOrderLines]
    .sort(
      byOrder(
        (id) => purchaseOrderLines.get(id)?.sortOrder ?? 0,
        (id) => purchaseOrderLines.get(id)?.createdAt ?? "",
        (id) => id
      )
    )
    .map((orderLineId) => {
      const orderLine = purchaseOrderLines.get(orderLineId)!;
      const factor = orderLine.conversionFactor || 1;
      const lineSplits = siblingsOf(orderLineId).map((line) => {
        const mine = placed.get(line.id) ?? [];
        const fromFile = new Set(
          mine
            .filter((unit) => unit.origin === "matched")
            .map((unit) => unit.index)
        );
        const entered: ReceiptSerialImportUnit[] = (
          unitsOnLine.get(line.id) ?? []
        )
          .filter((unit) => !fromFile.has(positionOf(unit.index) ?? -1))
          .flatMap((unit) => {
            const index = positionOf(unit.index);
            return index === null
              ? []
              : [
                  {
                    index,
                    serialNumber: unit.serialNumber ?? "",
                    expirationDate: unit.expirationDate,
                    origin: "entered" as const
                  }
                ];
          });
        const all = [...entered, ...mine].sort(byOrder((unit) => unit.index));
        const proposedQuantity = finalQuantity(line);
        const held = new Set(all.map((unit) => unit.index));
        return {
          receiptLineId: line.id,
          storageUnitId: line.storageUnitId,
          unitPrice: line.unitPrice,
          currentQuantity: line.receivedQuantity,
          proposedQuantity,
          enteredCount: entered.length,
          matchedCount: mine.filter((unit) => unit.origin === "matched").length,
          newCount: mine.filter((unit) => unit.origin === "new").length,
          emptyIndexes: Array.from(
            { length: Math.max(0, proposedQuantity) },
            (_, i) => i
          ).filter((index) => !held.has(index)),
          units: all
        };
      });
      const currentQuantity = round(
        lineSplits.reduce((sum, split) => sum + split.currentQuantity, 0)
      );
      const proposedQuantity = round(
        lineSplits.reduce((sum, split) => sum + split.proposedQuantity, 0)
      );
      const openQuantity = round(
        ((orderLine.purchaseQuantity ?? 0) -
          (orderLine.quantityReceived ?? 0)) *
          factor
      );
      return {
        purchaseOrderLineId: orderLineId,
        itemId: orderLine.itemId ?? "",
        partNumber: partNumberOf(orderLine.itemId ?? ""),
        openQuantity,
        currentQuantity,
        proposedQuantity,
        remainingOpen: round(openQuantity - proposedQuantity),
        splits: lineSplits
      };
    });

  const inSummary = new Set(
    lines.flatMap((line) => line.splits.map((split) => split.receiptLineId))
  );
  const alsoPosting: ReceiptSerialImportAlsoPosting[] = [
    ...state.lines
      .filter((line) => !inSummary.has(line.id) && line.receivedQuantity > 0)
      .sort(
        byOrder(
          (line) => line.createdAt,
          (line) => line.id
        )
      )
      .map((line) => ({
        type: "line" as const,
        receiptLineId: line.id,
        itemId: line.itemId,
        partNumber: partNumberOf(line.itemId),
        receivedQuantity: line.receivedQuantity
      })),
    ...state.fixedAssetLines
      .filter((line) => line.received)
      .sort(byOrder((line) => line.id))
      .map((line) => ({
        type: "fixedAsset" as const,
        fixedAssetLineId: line.id,
        serialNumber: line.serialNumber ?? ""
      }))
  ];

  const quantities = [...splits.values()]
    .filter((split) => split.added > 0)
    .map((split) => ({
      receiptLineId: split.line.id,
      receivedQuantity: finalQuantity(split.line)
    }))
    .sort(byOrder((line) => line.receiptLineId));
  const changesQuantity = quantities.some(
    (line) =>
      !equals(
        line.receivedQuantity,
        receiptLines.get(line.receiptLineId)!.receivedQuantity
      )
  );

  return { issues, lines, alsoPosting, units, quantities, changesQuantity };
}

const sortedObject = (value: Record<string, unknown>) =>
  Object.keys(value)
    .sort()
    .map((key) => [key, value[key]]);

/**
 * The before-state a confirmation binds, as text: everything the planner
 * reads, in a fixed order. Two reads give the same text only when they would
 * give the same plan.
 */
export function receiptSerialImportStateKey(state: ReceiptSerialImportState) {
  return JSON.stringify([
    state.receipt,
    state.purchaseOrder,
    [...state.lines]
      .sort(byOrder((line) => line.id))
      .map((line) => [
        line.id,
        line.itemId,
        line.lineId,
        round(line.receivedQuantity),
        round(line.outstandingQuantity),
        round(line.orderQuantity),
        round(line.conversionFactor ?? 1),
        round(line.unitPrice),
        line.storageUnitId,
        line.locationId,
        line.requiresSerialTracking,
        line.requiresBatchTracking,
        line.requiresInspection,
        line.createdAt
      ]),
    [...state.purchaseOrderLines]
      .sort(byOrder((line) => line.id))
      .map((line) => [
        line.id,
        line.itemId,
        line.purchaseOrderLineType,
        round(line.purchaseQuantity ?? 0),
        round(line.quantityReceived ?? 0),
        round(line.conversionFactor ?? 1),
        line.receivedComplete,
        line.sortOrder,
        line.createdAt
      ]),
    [...state.items]
      .sort(byOrder((item) => item.id))
      .map((item) => [
        item.id,
        item.readableId,
        item.readableIdWithRevision,
        item.itemTrackingType,
        item.shelfLifeMode,
        item.resolvedExpirationDate,
        [...item.batchPropertyIds].sort()
      ]),
    [...state.units]
      .sort(byOrder((unit) => unit.id))
      .map((unit) => [
        unit.id,
        unit.serialNumber,
        unit.itemId,
        unit.receiptLineId,
        unit.index ?? null,
        unit.expirationDate,
        sortedObject(unit.properties),
        unit.hasLiveHistory
      ]),
    [...state.claims]
      .sort(
        byOrder((claim) => serialIdentityKey(claim.itemId, claim.serialNumber))
      )
      .map((claim) => [
        claim.itemId,
        claim.serialNumber,
        [...claim.candidates]
          .sort(byOrder((unit) => unit.id))
          .map((unit) => [
            unit.id,
            unit.receiptId,
            unit.onVoidedReceipt,
            unit.hasLiveHistory
          ])
      ]),
    [...state.fixedAssetLines]
      .sort(byOrder((line) => line.id))
      .map((line) => [line.id, line.received, line.serialNumber])
  ]);
}

/**
 * The draft a confirmation promises, as text: each line's quantity and each
 * unit by id, line, position, item, serial, date and properties, with the
 * order balances and the rest that posts. With a plan, the draft after it is
 * written, each new unit under the id `newUnitId` gives it; without, the
 * draft as it is. A replay is answered as done only while the draft still
 * reads as promised, the same records included.
 *
 * @throws when a plan adds a unit and no `newUnitId` is given.
 */
export function receiptSerialImportResultKey(
  state: ReceiptSerialImportState,
  plan?: Pick<ReceiptSerialImportPlan, "units" | "quantities">,
  newUnitId?: (unit: ReceiptSerialImportWrite) => string
) {
  const idOf = (unit: ReceiptSerialImportWrite) => {
    if (unit.entityId) return unit.entityId;
    if (!newUnitId) throw new Error("A new unit needs the id it will get");
    return newUnitId(unit);
  };
  const quantities = new Map(
    (plan?.quantities ?? []).map((line) => [
      line.receiptLineId,
      line.receivedQuantity
    ])
  );
  const units = [
    ...state.units
      .filter(
        (unit) =>
          !plan?.units.some(
            (write) => write.entityId !== null && write.entityId === unit.id
          )
      )
      .map((unit) => ({
        id: unit.id,
        receiptLineId: unit.receiptLineId,
        index: unit.index ?? null,
        itemId: unit.itemId,
        serialNumber: unit.serialNumber,
        expirationDate: unit.expirationDate,
        properties: unit.properties
      })),
    ...(plan?.units ?? []).map((unit) => ({
      id: idOf(unit),
      receiptLineId: unit.receiptLineId,
      index: unit.index as unknown,
      itemId: unit.itemId as string | null,
      serialNumber: unit.serialNumber as string | null,
      expirationDate: unit.expirationDate,
      properties: unit.properties
    }))
  ];
  return JSON.stringify([
    state.receipt.id,
    state.receipt.status,
    [...state.lines]
      .sort(byOrder((line) => line.id))
      .map((line) => [
        line.id,
        line.itemId,
        line.lineId,
        round(quantities.get(line.id) ?? line.receivedQuantity),
        round(line.conversionFactor ?? 1),
        round(line.unitPrice),
        line.storageUnitId,
        line.locationId
      ]),
    units
      .map((unit) => [
        unit.id,
        unit.receiptLineId,
        unit.index,
        unit.itemId,
        unit.serialNumber,
        unit.expirationDate,
        sortedObject(unit.properties)
      ])
      .sort(byOrder((unit) => JSON.stringify(unit))),
    [...state.purchaseOrderLines]
      .sort(byOrder((line) => line.id))
      .map((line) => [
        line.id,
        round(line.purchaseQuantity ?? 0),
        round(line.quantityReceived ?? 0),
        line.receivedComplete
      ]),
    [...state.fixedAssetLines]
      .sort(byOrder((line) => line.id))
      .map((line) => [line.id, line.received, line.serialNumber])
  ]);
}

// ─── Pre-cutover multi-layer opening inventory migration loader ────────────

export const MIGRATION_INVENTORY_LAYER_MAX_ROWS = 500;

function isOpeningLayerIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

const openingLayerIsoDateField = z
  .string()
  .trim()
  .refine(isOpeningLayerIsoDate, "Expected an ISO YYYY-MM-DD calendar date");

export const openingLayerTrackedEntityValidator = z.object({
  readableId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .describe("Serial number or batch/lot number."),
  status: z.enum(["Available", "Reserved", "On Hold"]).optional(),
  expirationDate: openingLayerIsoDateField.nullish(),
  attributes: z.record(z.string(), z.unknown()).optional()
});

export type OpeningLayerTrackedEntityInput = z.infer<
  typeof openingLayerTrackedEntityValidator
>;

export const openingInventoryLayerRowValidator = z.object({
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe("Immutable source layer identifier preserved verbatim."),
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
  itemId: z.string().trim().min(1).optional(),
  itemExternalId: z.string().trim().min(1).optional(),
  locationId: z.string().trim().min(1).optional(),
  locationExternalId: z.string().trim().min(1).optional(),
  storageUnitId: z.string().trim().min(1).nullish(),
  storageUnitExternalId: z.string().trim().min(1).nullish(),
  projectId: z.string().trim().min(1).nullish(),
  trackedEntity: openingLayerTrackedEntityValidator.nullish(),
  originalDate: openingLayerIsoDateField.optional(),
  postingDate: openingLayerIsoDateField.describe(
    "Historical acquisition/receipt date (YYYY-MM-DD), strictly before cutover date."
  ),
  period: z.string().trim().min(1).max(32).optional(),
  quantity: z
    .number()
    .positive()
    .finite()
    .describe("Positive layer quantity in inventory units."),
  unitCost: z
    .number()
    .min(0)
    .finite()
    .describe("Non-negative unit cost in company base currency."),
  comment: z.string().trim().max(500).nullish(),
  dimensions: z.array(migrationDimensionTagValidator).max(32).optional(),
  supportingReferences: z
    .array(migrationSupportingRefValidator)
    .max(32)
    .optional()
});

export type OpeningInventoryLayerRowInput = z.infer<
  typeof openingInventoryLayerRowValidator
>;

export const importOpeningLayersValidator = z.object({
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
  cutoverDate: openingLayerIsoDateField
    .optional()
    .describe(
      "Optional planned cutover date (YYYY-MM-DD); every layer postingDate must precede it."
    ),
  dryRun: z
    .boolean()
    .describe(
      "True for a side-effect-free preview returning dispositions and confirmationToken; false to commit atomically."
    ),
  confirmationToken: z.string().trim().min(1).max(512).optional(),
  rows: z
    .array(openingInventoryLayerRowValidator)
    .describe(
      "1 to 500 opening inventory cost layers per batch (max 1 MiB payload); input order breaks same-day ties."
    )
});

export type ImportOpeningLayersInput = z.infer<
  typeof importOpeningLayersValidator
>;
