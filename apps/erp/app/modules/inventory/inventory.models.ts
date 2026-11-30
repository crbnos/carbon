// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { GateLevel } from "@carbon/database/access";
import { equals, round } from "@carbon/database/precision";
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
import { z } from "zod";
import { zfd } from "zod-form-data";
import { batchPropertyDataTypes } from "../items/items.models";
import { booleanField } from "../shared/shared.models";

export const demandPeriodTypes = ["Week", "Day", "Month"] as const;
export const demandSourceTypes = ["Sales Order", "Job Material"] as const;

// Stockable item types — the subset of the shared `itemType` list that can
// hold inventory. Services are Non-Inventory (never stocked, counted, planned,
// or storage-ruled), so they are deliberately excluded here.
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

// Kanban-specific replenishment systems. Distinct from `replenishmentSystemTypes`
// (an item-level enum used by planning/MRP): a kanban can Buy, Make, or Transfer.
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

// Manual override of a tracked entity's expirationDate. Reason is required
// because the override is recorded on the entity's attributes JSONB so the
// trace popover can surface it later.
export const trackedEntityExpiryValidator = z.object({
  trackedEntityId: z.string().min(1),
  // ISO date (YYYY-MM-DD). Empty clears the column entirely.
  expirationDate: zfd.text(z.string().optional()),
  reason: z
    .string()
    .min(3, { message: "Reason must be at least 3 characters" })
    .max(500)
});

// Header create/update. `storageUnitIds` and `itemType` are the optional scope
// used at creation to generate the count lines; they are not stored columns of
// their own (they live under the header's `scope` JSONB).
export const inventoryCountValidator = z.object({
  id: zfd.text(z.string().optional()),
  locationId: z.string().min(1, { message: "Location is required" }),
  isBlind: zfd.checkbox(),
  notes: zfd.text(z.string().optional()),
  storageUnitIds: zfd.repeatableOfType(z.string()).optional(),
  itemType: zfd.text(z.enum(inventoryItemTypes).optional())
});

// Per-line count entry. A blank `countedQuantity` (undefined) means "not counted"
// and is skipped at post — only an explicit 0 zeroes stock. Counted quantities
// are non-negative, which guarantees on-hand never goes negative.
export const inventoryCountLineValidator = z.object({
  id: z.string().min(1),
  countedQuantity: zfd.numeric(
    z
      .number()
      .min(0, { message: "Counted quantity cannot be negative" })
      .optional()
  )
});

// A scanned or typed code on a count, in one storage unit. `itemId` picks the
// item when the code matches 2 or more items, or names the item of a new
// serial or batch number. `quantity` is a batch's or an untracked item's count.
export const inventoryCountScanValidator = z.object({
  storageUnitId: zfd.text(z.string().optional()),
  code: z.string().trim().min(1, { message: "Code is required" }),
  itemId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(
    z.number().min(0, { message: "Quantity cannot be negative" }).optional()
  )
});

// A unit the counter adds by hand from a group's expanded row.
export const inventoryCountUnitValidator = z.object({
  storageUnitId: zfd.text(z.string().optional()),
  code: z.string().trim().min(1, { message: "Serial / Batch is required" }),
  itemId: z.string().min(1, { message: "Item is required" }),
  quantity: zfd.numeric(
    z.number().min(0, { message: "Quantity cannot be negative" }).optional()
  )
});

// A count results file: Item, Storage Unit, Serial / Batch, Counted Quantity.
export const inventoryCountImportValidator = z.object({
  file: zfd.file()
});

// Put a cost of the user's own on one serial unit in stock (FIFO / LIFO).
export const serialUnitRecostValidator = z.object({
  trackedEntityId: z.string().min(1, { message: "Unit is required" }),
  unitCost: zfd.numeric(
    z.number().min(0, { message: "Unit cost cannot be negative" })
  ),
  offsetAccountId: zfd.text(z.string().optional()),
  postingDate: z.string().min(1, { message: "Posting date is required" })
});

// Exactly the types the post-inventory-adjustment server function accepts —
// NOT itemLedgerTypes. That wider ledger enum leaked into the published API
// schema here, so API/MCP callers were offered "Purchase" etc. and every such
// call failed with the generic fallback message. Keep in sync with the server
// function's payloadValidator.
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

// Gives stock with no batch number a batch, in the storage unit it is in.
export const assignBatchValidator = z.object({
  locationId: z.string().min(1, { message: "Location is required" }),
  storageUnitId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(
    z.number().positive({ message: "Quantity must be greater than 0" })
  ),
  readableId: z.string().trim().min(1, { message: "Batch number is required" }),
  expirationDate: zfd.text(z.string().optional())
});

// Corrects a posted stock movement: the user enters the SIGNED quantity the
// movement should have been; the server function derives the delta against the
// movement's current effective quantity and books one opposite movement linked
// via correctionOfItemLedgerId.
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
  return status !== null && status !== undefined && status !== "Draft";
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
  return status !== null && status !== undefined && status !== "Draft";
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

// A picking list locks once it is Completed, Partial, or Cancelled — all
// terminal outcomes: no further picks or unpicks are allowed until it is
// reopened (which requires the inventory `delete` permission, ERP-only).
export function isPickingListLocked(
  status: string | null | undefined
): boolean {
  return (
    status === "Completed" || status === "Partial" || status === "Cancelled"
  );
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

// Issuing (or re-issuing) a shipment's Certificate of Conformance. A re-issue
// needs a reason (the DB refuses revision > 0 without one); emailing needs a
// contact to send to.
export const certificateOfConformanceIssueValidator = z
  .object({
    reasonForUpdate: zfd.text(z.string().optional()),
    email: zfd.checkbox(),
    customerContact: zfd.text(z.string().optional()),
    cc: z.array(z.string()).optional()
  })
  .refine((data) => (data.email ? !!data.customerContact : true), {
    message: "Customer contact is required",
    path: ["customerContact"]
  });

export const certificateOfConformanceSendValidator = z.object({
  customerContact: z
    .string()
    .min(1, { message: "Customer contact is required" }),
  cc: z.array(z.string()).optional()
});

/**
 * Storage Types, which Parts opened before storageType moved here: its page or
 * the writer it keeps (`alsoWrittenBy`). A literal, so the MCP manifest can read it.
 */
export const storageTypesGate = <L extends GateLevel>(level: L) =>
  [{ "inventory.storageTypes": level }, { "parts.parts": level }] as const;
