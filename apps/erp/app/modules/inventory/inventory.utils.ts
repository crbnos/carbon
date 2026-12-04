// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { round } from "@carbon/database/precision";
import { parseCsvLines } from "@carbon/files/csv";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getItemStorageUnitQuantities } from "../items/items.utils";

/** A lineage depth the traceability graph walks: 1 to 5 hops. */
export function clampDepth(n: number): number {
  return Math.min(Math.max(1, n), 5);
}

type TrackedEntityStatus = Database["public"]["Enums"]["trackedEntityStatus"];

/**
 * The tracked-entity statuses a shipment of this source may ship. A return to
 * a customer ships what came back on the return: returned stock, On Hold
 * until it leaves, and a serviced unit, Available at the depot. A return to a
 * supplier ships good stock or the units an inspection or issue rejected —
 * sending rejects back is the point of the return. Everything else ships
 * Available stock only. `assignShipmentLineEntity`, `ShipmentLines` and
 * `ShipmentPostModal` all read this, so tracking and posting never disagree.
 */
export function shippableEntityStatuses(
  sourceDocument: string | null | undefined
): TrackedEntityStatus[] {
  if (sourceDocument === "Sales Return Order") return ["On Hold", "Available"];
  if (sourceDocument === "Purchase Return Order") {
    return ["Available", "Rejected"];
  }
  return ["Available"];
}

/**
 * How many units a supplier return shipment line puts back before shipping
 * them: the line's units an inspection reject already wrote off, less what
 * the line's earlier shipments already put back. The written-off units are
 * the first the line ships.
 */
export function writeOffRestoreQuantity({
  shipped,
  writtenOff,
  shippedBefore
}: {
  shipped: number;
  writtenOff: number;
  shippedBefore: number;
}): number {
  return Math.max(0, Math.min(shipped, writtenOff - shippedBefore));
}

export function isShippableEntityStatus(
  sourceDocument: string | null | undefined,
  status: string | null | undefined
): boolean {
  return (shippableEntityStatuses(sourceDocument) as string[]).includes(
    status ?? ""
  );
}

type ItemTrackingType = Database["public"]["Enums"]["itemTrackingType"];

const UNIT_WORDING = {
  Batch: { tracked: "Batch-tracked", unit: "batch", number: "Batch number" },
  Serial: {
    tracked: "Serial-tracked",
    unit: "serial unit",
    number: "Serial number"
  }
} as const;

function unitWording(itemTrackingType: ItemTrackingType | null | undefined) {
  return itemTrackingType === "Batch" || itemTrackingType === "Serial"
    ? UNIT_WORDING[itemTrackingType]
    : null;
}

/**
 * Why an adjustment that adds stock cannot post, or null. Batch and serial
 * stock belongs to a unit: the increase names one (`trackedEntityId`; the
 * posting gives a new unit its id), and a unit it creates carries its batch
 * or serial number (`readableId`). An
 * existing unit keeps a number too: the one sent, or the one it has, and a
 * number sent is never blank. The adjustment posting reads it, so the
 * quantities page, the API, MCP and the MES refuse alike.
 */
export function stockIncreaseRefusal({
  itemTrackingType,
  trackedEntityId,
  createsUnit,
  readableId,
  currentReadableId
}: {
  itemTrackingType: ItemTrackingType | null | undefined;
  trackedEntityId: string | null | undefined;
  /** The increase creates the unit `trackedEntityId` names. */
  createsUnit: boolean;
  readableId: string | null | undefined;
  /** The number an existing unit already has. */
  currentReadableId?: string | null;
}): string | null {
  const wording = unitWording(itemTrackingType);
  if (!wording) return null;
  if (!trackedEntityId) {
    return `${wording.tracked} stock must go into a ${wording.unit}: send its trackedEntityId, or its ${wording.number.toLowerCase()} as readableId for a new one`;
  }
  const number = createsUnit ? readableId : (readableId ?? currentReadableId);
  if (!number?.trim()) {
    return `${wording.number} is required`;
  }
  return null;
}

/**
 * Why a number sent for an existing batch or serial unit cannot be written,
 * or null. A unit keeps its number whatever the adjustment does to its
 * quantity: a blank one is refused, and sending none keeps the one it has.
 */
export function blankUnitNumberRefusal({
  itemTrackingType,
  readableId
}: {
  itemTrackingType: ItemTrackingType | null | undefined;
  readableId: string | null | undefined;
}): string | null {
  const wording = unitWording(itemTrackingType);
  if (!wording || readableId === undefined || readableId === null) return null;
  return readableId.trim() ? null : `${wording.number} is required`;
}

/**
 * Whether the adjustment form asks for the batch or serial number. A new
 * unit needs one when stock is added; an existing unit with none needs one
 * when a positive adjustment or Set Quantity raises it. The adjustment
 * posting refuses both without a number (`stockIncreaseRefusal`).
 */
export function adjustmentNeedsNumber({
  adjustmentType,
  unit,
  quantity
}: {
  adjustmentType: string;
  /** The unit adjusted, or null for a new one. */
  unit: { quantity: number; readableId: string | null } | null;
  /** The quantity entered: the target for Set Quantity. */
  quantity: number;
}): boolean {
  if (!unit) {
    return (
      adjustmentType === "Positive Adjmt." || adjustmentType === "Set Quantity"
    );
  }
  if (unit.readableId?.trim()) return false;
  return (
    adjustmentType === "Positive Adjmt." ||
    (adjustmentType === "Set Quantity" && quantity > unit.quantity)
  );
}

/**
 * Why a quantity-only material issue cannot post, or null. Batch and serial
 * stock leaves by unit, so a quantity-only issue of such an item would count
 * as issued and take nothing out of stock.
 */
export function untrackedIssueRefusal(item: {
  itemTrackingType: ItemTrackingType | null | undefined;
  readableIdWithRevision: string | null | undefined;
}): string | null {
  const wording = unitWording(item.itemTrackingType);
  if (!wording) return null;
  return `${item.readableIdWithRevision ?? "This item"} is ${wording.tracked.toLowerCase()}: issue it by ${wording.number.toLowerCase()}`;
}

/**
 * Why an Unscrap that names no unit cannot post, or null. Batch and serial
 * stock comes back by unit: the scrapped unit itself is unscrapped, and
 * stock scrapped with no number comes back with a positive adjustment into a
 * numbered unit.
 */
export function untrackedUnscrapRefusal(item: {
  itemTrackingType: ItemTrackingType | null | undefined;
  readableIdWithRevision: string | null | undefined;
}): string | null {
  const wording = unitWording(item.itemTrackingType);
  if (!wording) return null;
  return `${item.readableIdWithRevision ?? "This item"} is ${wording.tracked.toLowerCase()}: unscrap the scrapped ${wording.unit}, or add the stock to a ${wording.unit} with a positive adjustment`;
}

type ShipmentTag = {
  status: string | null;
  attributes: unknown;
};

function tagLineId(tag: { attributes: unknown }): unknown {
  return (tag.attributes as Record<string, unknown> | null)?.["Shipment Line"];
}

/**
 * The tags that name a line the shipment still has. A unit can keep a tag for
 * a line that was deleted (a re-source, a removed line); that unit is not on
 * the shipment.
 */
export function liveShipmentTags<T extends { attributes: unknown }>(
  tags: T[],
  lineIds: Iterable<string>
): T[] {
  const live = new Set(lineIds);
  return tags.filter((tag) => {
    const lineId = tagLineId(tag);
    return typeof lineId === "string" && live.has(lineId);
  });
}

export type SerialLineShortfall = {
  lineId: string;
  itemId: string | null;
  shipped: number;
  assigned: number;
};

/**
 * The serial lines whose shippable assigned units differ from the quantity
 * they ship. A serial line books one ledger row per unit but cost and the
 * order for its shipped quantity, so the two must agree before posting.
 */
export function serialLineShortfalls(
  sourceDocument: string | null | undefined,
  lines: {
    id: string;
    itemId: string | null;
    requiresSerialTracking: boolean | null;
    shippedQuantity: number | null;
  }[],
  tags: ShipmentTag[]
): SerialLineShortfall[] {
  return lines.flatMap((line) => {
    if (!line.requiresSerialTracking) return [];
    const shipped = Number(line.shippedQuantity ?? 0);
    const assigned = tags.filter(
      (tag) =>
        tagLineId(tag) === line.id &&
        isShippableEntityStatus(sourceDocument, tag.status)
    ).length;
    return assigned === shipped
      ? []
      : [{ lineId: line.id, itemId: line.itemId, shipped, assigned }];
  });
}

export function serialShortfallMessage(
  shortfall: SerialLineShortfall,
  itemReadableId: string | null | undefined
): string {
  const item = itemReadableId ?? shortfall.itemId ?? shortfall.lineId;
  return `Serial numbers are missing or unavailable: ${item} ships ${shortfall.shipped}, serial numbers assigned: ${shortfall.assigned}`;
}

export async function getReceiptTracking(
  client: SupabaseClient<Database>,
  receiptId: string,
  companyId: string
) {
  return client
    .from("trackedEntity")
    .select("*")
    .eq("attributes ->> Receipt", receiptId)
    .eq("companyId", companyId);
}

export async function getShipmentTracking(
  client: SupabaseClient<Database>,
  shipmentId: string,
  companyId: string
) {
  return client
    .from("trackedEntity")
    .select("*")
    .eq("attributes ->> Shipment", shipmentId)
    .eq("companyId", companyId);
}

export async function getDefaultStorageUnitForJob(
  client: SupabaseClient<Database>,
  itemId: string,
  locationId: string,
  companyId: string,
  /** A bin stock is taken from (a sales order line ships from it), not one it
   *  lands in: a non-nettable (quarantine) default is passed over too. */
  { source = false }: { source?: boolean } = {}
): Promise<string | null> {
  const pickMethod = await client
    .from("pickMethod")
    .select("defaultStorageUnitId, storageUnit(effectiveNettable)")
    .eq("itemId", itemId)
    .eq("locationId", locationId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (
    pickMethod.data?.defaultStorageUnitId &&
    !(source && pickMethod.data.storageUnit?.effectiveNettable === false)
  ) {
    return pickMethod.data.defaultStorageUnitId;
  }

  const itemStorageUnitQuantities = await getItemStorageUnitQuantities(
    client,
    itemId,
    companyId,
    locationId
  );

  // A non-nettable unit (quarantine) is never the guessed default.
  const stockedIds = Array.from(
    new Set(
      (itemStorageUnitQuantities.data ?? [])
        .map((row) => row.storageUnitId)
        .filter((id): id is string => !!id)
    )
  );
  const nonNettable =
    stockedIds.length > 0
      ? await client
          .from("storageUnit")
          .select("id")
          .in("id", stockedIds)
          .eq("companyId", companyId)
          .eq("effectiveNettable", false)
      : { data: [], error: null };
  // Without the flags any bin could be a quarantine bin: guess none.
  if (nonNettable.error) return null;
  const excluded = new Set((nonNettable.data ?? []).map((row) => row.id));
  const candidates = (itemStorageUnitQuantities.data ?? []).filter(
    (row) => !row.storageUnitId || !excluded.has(row.storageUnitId)
  );

  if (candidates.length) {
    // Find the storage unit with the highest quantity
    const storageUnitWithHighestQuantity = candidates.reduce((max, current) => {
      return (current.quantity ?? 0) > (max.quantity ?? 0) ? current : max;
    });

    return storageUnitWithHighestQuantity.storageUnitId;
  }

  return null;
}
/**
 * Keyset-paginated item-ledger activity for the per-item Activity panel.
 *
 * Pages on `entryNumber` (a NOT NULL, per-company-unique, monotonic insertion
 * sequence that is co-ordered with `createdAt`), which lets us:
 *  - anchor the first load directly on a specific entry (`inclusive` + the
 *    entry's `entryNumber`) instead of paging from newest, and
 *  - load in both directions (`older` below, `newer` above).
 *
 * Returns rows newest→oldest regardless of direction. No `count` — `hasMore` is
 * inferred from a full page, so there's no whole-table count per request.
 */
export async function getItemLedgerActivity(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    companyId: string;
    locationId: string;
    /** entryNumber to page from; omit to start from the newest entry. */
    entryNumber?: number;
    direction?: "older" | "newer";
    /** include the cursor row itself (used for the anchored first load). */
    inclusive?: boolean;
  }
) {
  const pageSize = 20;
  const direction = args.direction ?? "older";

  let query = client
    .from("itemLedger")
    .select("*, storageUnit(name), trackedEntity(readableId)")
    .eq("itemId", args.itemId)
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId);

  if (args.entryNumber !== undefined) {
    if (direction === "older") {
      query = args.inclusive
        ? query.lte("entryNumber", args.entryNumber)
        : query.lt("entryNumber", args.entryNumber);
    } else {
      query = args.inclusive
        ? query.gte("entryNumber", args.entryNumber)
        : query.gt("entryNumber", args.entryNumber);
    }
  }

  // Scan toward the requested direction so the page is contiguous with the
  // cursor, then always hand back newest→oldest for rendering/prepending.
  query = query
    .order("entryNumber", { ascending: direction === "newer" })
    .limit(pageSize);

  const { data, error } = await query;

  const rows =
    direction === "newer" ? (data ?? []).slice().reverse() : (data ?? []);
  return { data: rows, hasMore: (data?.length ?? 0) === pageSize, error };
}

export type NonNettableUnit = {
  id: string;
  name: string;
  parentId: string | null;
  nettable: boolean;
  storageTypeIds: string[] | null;
};

/**
 * Why a unit that is nettable by its own flag is non-nettable: one of its own
 * storage types first, else the nearest parent that is non-nettable by its own
 * flag or a type. `units` holds the unit's ancestors by id; `nonNettableTypes`
 * the names of the company's non-nettable storage types by id. Null when
 * nothing above the unit makes it non-nettable.
 */
export function nonNettableSource(
  unit: Pick<NonNettableUnit, "parentId" | "storageTypeIds">,
  units: Map<string, NonNettableUnit>,
  nonNettableTypes: Map<string, string>
): { via: "storageType" | "parent"; name: string } | null {
  const ownType = (unit.storageTypeIds ?? []).find((id) =>
    nonNettableTypes.has(id)
  );
  if (ownType) {
    return { via: "storageType", name: nonNettableTypes.get(ownType)! };
  }

  const seen = new Set<string>();
  let parentId = unit.parentId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = units.get(parentId);
    if (!parent) return null;
    const hasType = (parent.storageTypeIds ?? []).some((id) =>
      nonNettableTypes.has(id)
    );
    if (!parent.nettable || hasType) {
      return { via: "parent", name: parent.name };
    }
    parentId = parent.parentId;
  }
  return null;
}

export type InventoryCountLineState =
  | "Not counted"
  | "Found"
  | "Missing"
  | "Unexpected";

/** A count line's state comes from its quantities; no column stores it. */
export function inventoryCountLineState(line: {
  countedQuantity: number | null;
  foundDuringCount: boolean;
}): InventoryCountLineState {
  if (line.foundDuringCount) return "Unexpected";
  if (line.countedQuantity === null) return "Not counted";
  if (Number(line.countedQuantity) === 0) return "Missing";
  return "Found";
}

/** The id of a count group, as the `inventoryCountGroups` view builds it. */
export function inventoryCountGroupId(line: {
  inventoryCountId: string;
  itemId: string;
  storageUnitId: string | null;
}): string {
  return `${line.inventoryCountId}:${line.itemId}:${line.storageUnitId ?? ""}`;
}

/** The count group columns a blind count withholds until it is posted. */
export const BLIND_COUNT_GROUP_COLUMNS: string[] = [
  "expectedQuantity",
  "variance",
  "missingCount",
  "notCountedCount"
];

/** A blind count withholds what the system expects until it is posted. */
export function isBlindCountEntry(count: {
  isBlind: boolean | null;
  status: string | null;
}): boolean {
  return Boolean(count.isBlind) && count.status !== "Posted";
}

/**
 * The columns of a count results file. The per-unit export writes them, so a
 * counter can export, fill in Counted Quantity and import the same file.
 */
export const INVENTORY_COUNT_CSV_COLUMNS = [
  "Item",
  "Storage Unit",
  "Serial / Batch",
  "Counted Quantity"
] as const;

export type InventoryCountCsvRow = {
  line: number;
  item: string;
  storageUnit: string;
  code: string;
  // null: the row is listed but not counted yet.
  quantity: number | null;
};

export type InventoryCountCsvError = { line: number; message: string };

/**
 * Reads a count results file. Columns are found by name, in any order; other
 * columns (State, Item Name) are ignored. A row with no Counted Quantity is
 * not counted yet: its quantity is null.
 */
export function parseInventoryCountCsv(text: string): {
  rows: InventoryCountCsvRow[];
  errors: InventoryCountCsvError[];
} {
  const { lines, errors: syntaxErrors } = parseCsvLines(text);
  if (syntaxErrors.length > 0) {
    return {
      rows: [],
      errors: syntaxErrors.map((error) => ({
        line: (error.row ?? 0) + 1,
        message: `The file cannot be read: ${error.message}`
      }))
    };
  }
  const [header, ...body] = lines;
  if (!header) {
    return { rows: [], errors: [{ line: 1, message: "The file is empty" }] };
  }
  const column = (name: string) =>
    header.cells.findIndex(
      (cell) => cell.trim().toLowerCase() === name.toLowerCase()
    );
  const [itemAt, unitAt, codeAt, quantityAt] =
    INVENTORY_COUNT_CSV_COLUMNS.map(column);
  const missing = INVENTORY_COUNT_CSV_COLUMNS.filter(
    (_, index) => [itemAt, unitAt, codeAt, quantityAt][index] < 0
  );
  if (missing.length > 0) {
    return {
      rows: [],
      errors: [
        {
          line: header.line,
          message: `Missing column: ${missing.join(", ")}`
        }
      ]
    };
  }

  const rows: InventoryCountCsvRow[] = [];
  const errors: InventoryCountCsvError[] = [];
  const lastColumn = Math.max(itemAt, unitAt, codeAt, quantityAt);
  for (const { line, cells } of body) {
    // A short row lost its cells; an empty Counted Quantity cell is kept.
    if (cells.length <= lastColumn) {
      errors.push({ line, message: "The row has fewer cells than the header" });
      continue;
    }
    const item = cells[itemAt] ?? "";
    const quantityText = cells[quantityAt] ?? "";
    if (!item) {
      errors.push({ line, message: "Item is required" });
      continue;
    }
    const quantity = quantityText === "" ? null : Number(quantityText);
    if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0)) {
      errors.push({
        line,
        message: `Counted Quantity "${quantityText}" is not a number of 0 or more`
      });
      continue;
    }
    rows.push({
      line,
      item,
      storageUnit: cells[unitAt] ?? "",
      code: cells[codeAt] ?? "",
      quantity
    });
  }
  return { rows, errors };
}

/**
 * A batch split keeps its number on every part, so one bin can hold 2 or more
 * parts of one batch. A count of that number covers all of them: fill each
 * part up to its expected quantity in the given order, put any surplus on the
 * last part, and count the parts left over as 0.
 */
export function spreadBatchCount(
  parts: { id: string; systemQuantity: number }[],
  counted: number
): { lineId: string; countedQuantity: number }[] {
  let left = counted;
  return parts.map((part, index) => {
    const isLast = index === parts.length - 1;
    const take = round(
      isLast ? left : Math.min(left, Math.max(Number(part.systemQuantity), 0))
    );
    left = round(left - take);
    return { lineId: part.id, countedQuantity: take };
  });
}

/**
 * The tracked-entity list has one column per batch property label, across
 * items: "Heat number" on three materials is one column, and its filter finds
 * a heat on any of them. The column id (and URL filter key) is the label as a
 * slug, so it holds no ":" (the filter separator) and survives a new item.
 */
export const BATCH_PROPERTY_COLUMN_PREFIX = "property.";

export function batchPropertyColumnKey(label: string) {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return `${BATCH_PROPERTY_COLUMN_PREFIX}${slug}`;
}

export type BatchPropertyDataType =
  Database["public"]["Enums"]["configurationParameterDataType"];

export type BatchPropertyColumn = {
  key: string;
  label: string;
  /** "text" when the items' properties of this label disagree. */
  dataType: BatchPropertyDataType;
  listOptions: string[];
  /** The `batchProperty` rows behind the column, one per item. */
  properties: { id: string; itemId: string }[];
};

/** Groups an item's batch property definitions into list columns by label. */
export function batchPropertyColumns(
  properties: {
    id: string;
    itemId: string;
    label: string;
    dataType: BatchPropertyDataType;
    listOptions: string[] | null;
  }[]
): BatchPropertyColumn[] {
  const byKey = new Map<string, BatchPropertyColumn>();
  for (const property of properties) {
    const key = batchPropertyColumnKey(property.label);
    if (key === BATCH_PROPERTY_COLUMN_PREFIX) continue;
    const column = byKey.get(key);
    if (!column) {
      byKey.set(key, {
        key,
        label: property.label.trim(),
        dataType: property.dataType,
        listOptions: [...(property.listOptions ?? [])],
        properties: [{ id: property.id, itemId: property.itemId }]
      });
      continue;
    }
    column.properties.push({ id: property.id, itemId: property.itemId });
    if (column.dataType !== property.dataType) column.dataType = "text";
    for (const option of property.listOptions ?? []) {
      if (!column.listOptions.includes(option)) column.listOptions.push(option);
    }
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.label.localeCompare(b.label)
  );
}

/** A row's value for a property column: the one its item's property holds. */
export function batchPropertyValue(
  column: BatchPropertyColumn,
  row: { itemId: string | null; attributes: unknown }
): unknown {
  const attributes = (row.attributes ?? {}) as Record<string, unknown>;
  const property = column.properties.find((p) => p.itemId === row.itemId);
  return property ? attributes[property.id] : undefined;
}

/** A row's CSV value for a property column: the value as text, or empty. */
export function batchPropertyExportValue(
  column: BatchPropertyColumn,
  row: { itemId: string | null; attributes: unknown }
): string | null {
  const value = batchPropertyValue(column, row);
  return value === undefined || value === null ? null : String(value);
}

/** A filter value quoted for a PostgREST `or` / `and` list. */
function postgrestValue(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The PostgREST `or` filter for a property column filter: the value on any of
 * the label's items. A yes/no property that was never set reads "No", like
 * the switch on the receipt. `between` is `from,to`, either side open.
 */
export function batchPropertyFilter(
  column: BatchPropertyColumn,
  operator: string,
  value: string
): string {
  const clauses = column.properties.map(({ id, itemId }) => {
    const path = `attributes->>${id}`;
    if (operator === "between") {
      const [from, to] = value.split(",");
      const bounds = [
        from ? `${path}.gte.${postgrestValue(from)}` : null,
        to ? `${path}.lte.${postgrestValue(to)}` : null
      ].filter(Boolean);
      return bounds.length > 0
        ? `and(${bounds.join(",")})`
        : `${path}.not.is.null`;
    }
    const values = operator === "in" ? value.split(",") : [value];
    const matches = [`${path}.in.(${values.map(postgrestValue).join(",")})`];
    if (column.dataType === "boolean" && values.includes("false")) {
      matches.push(`and(itemId.eq.${postgrestValue(itemId)},${path}.is.null)`);
    }
    return matches.join(",");
  });
  return clauses.join(",");
}

/** The flash after a shipment is made or rebuilt: lines left off are named on its second line. */
export function shipmentLinesFlash(warnings: string[], message?: string) {
  return warnings.length > 0
    ? {
        message: "Some lines were left off the shipment",
        description: warnings.join(" ")
      }
    : { message };
}
