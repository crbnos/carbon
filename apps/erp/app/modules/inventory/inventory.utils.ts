// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Database, fetchAllRecords } from "@carbon/database";
import { firstArticleItemRevision } from "@carbon/database/first-article";
import { round } from "@carbon/database/precision";
import { parseCsvLines } from "@carbon/files/csv";
import { parseDate } from "@internationalized/date";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getItemStorageUnitQuantities } from "../items/items.utils";
import type { CertificationLineageRow } from "../quality/quality.utils";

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

/**
 * Every tracked entity on a receipt, in id order. Read in pages past the API's
 * row cap: a receipt can hold more serials than one response returns. A failed
 * page fails the whole read, so a caller never mistakes it for missing units.
 */
export async function getReceiptTracking(
  client: SupabaseClient<Database>,
  receiptId: string,
  companyId: string
) {
  return fetchAllRecords<Database["public"]["Tables"]["trackedEntity"]["Row"]>(
    () =>
      client
        .from("trackedEntity")
        .select("*")
        .eq("attributes ->> Receipt", receiptId)
        .eq("companyId", companyId)
        .order("id")
  );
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

/**
 * A unit's item. A unit started on a job names the job as its source document,
 * so the item is `itemId`; a unit written before that column names its item
 * only as its `Item` source document.
 */
export function trackedEntityItemId(entity: {
  itemId: string | null;
  sourceDocument: string | null;
  sourceDocumentId: string | null;
}): string | null {
  return (
    entity.itemId ??
    (entity.sourceDocument === "Item" ? entity.sourceDocumentId : null)
  );
}

/**
 * The PostgREST `or` filter for the units of the items in an `eq` or `in`
 * filter on `itemId`, by the same rule as `trackedEntityItemId`. Null for
 * another operator, which filters the column as it is.
 */
export function trackedEntityItemFilter(
  operator: string,
  value: string
): string | null {
  if (operator !== "eq" && operator !== "in") return null;
  const ids = (operator === "in" ? value.split(",") : [value])
    .map(postgrestValue)
    .join(",");
  return `itemId.in.(${ids}),and(itemId.is.null,sourceDocument.eq.Item,sourceDocumentId.in.(${ids}))`;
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

// The serial editor on a receipt line: each serial keeps its own expiration
// date. Pure, shared by the operation that saves a box and the editor that
// shows the boxes.

/** A real calendar date written YYYY-MM-DD (2027-02-30 is not one). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    // parseDate clamps an impossible day, so a round trip tells them apart.
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

export type SerialExpiryWrite =
  /** Write no new date: an existing unit keeps its saved one (`keepDate`), a
   *  new one gets none or the item's calculated shelf life. */
  | { kind: "keep" }
  | { kind: "set"; date: string }
  /** The form's date was the line's single date, and it may be another
   *  unit's: refuse rather than overwrite this unit's own. */
  | { kind: "stale" };

/**
 * What a serial save does to the unit's expiration date.
 *
 * `scope: "unit"` is the per-serial editor: the date is this unit's own.
 * Without it the date came from a form that showed one date for the whole
 * line (an older page still open during a rollout). That date is right for a
 * new unit, for a unit that already has it, and for a line whose units all
 * share the target's date, no date included (changing it was that form's
 * purpose). Otherwise it may be another unit's date: refuse, so the person
 * reloads and sees each date. A saved unit with no date counts as a date of
 * its own, not as an empty box.
 */
export function planSerialExpiryWrite(args: {
  scope?: "unit";
  date?: string | null;
  /** The unit the save writes to; undefined for a new unit. */
  target?: { expirationDate: string | null };
  /** The dates of every unit on the line, the target's included. */
  lineDates: (string | null)[];
}): SerialExpiryWrite {
  const date = args.date?.trim();
  if (!date) return { kind: "keep" };
  if (args.scope === "unit" || !args.target) return { kind: "set", date };

  const current = args.target.expirationDate ?? null;
  if (current === date) return { kind: "set", date };
  return args.lineDates.every((value) => (value ?? null) === current)
    ? { kind: "set", date }
    : { kind: "stale" };
}

/**
 * The date a serial save passes to the tracking function. With no new date
 * an existing unit's saved date is passed back: given none, the function
 * would work out a calculated shelf life again from today and replace it.
 */
export function serialExpiryArgument(
  write: SerialExpiryWrite,
  target: { expirationDate: string | null } | undefined
): string | null {
  if (write.kind === "set") return write.date;
  return target?.expirationDate ?? null;
}

/** A unit as the receipt's tracking read returns it. */
export type ReceiptTrackingUnit = {
  id: string;
  readableId: string | null;
  expirationDate: string | null;
  attributes: unknown;
};

export type SerialBoxUnit = {
  id: string;
  number: string;
  expirationDate: string | null;
};

/**
 * The receipt's units by line, then by box. A box that more than one unit
 * claims keeps the one with the lowest id, the order the read returns.
 */
export function indexReceiptTracking<T extends ReceiptTrackingUnit>(
  units: readonly T[]
): Map<string, Map<number, T>> {
  const byLine = new Map<string, Map<number, T>>();
  for (const unit of units) {
    const attributes = (unit.attributes ?? {}) as Record<string, unknown>;
    const lineId = attributes["Receipt Line"];
    const index = Number(attributes["Receipt Line Index"]);
    if (typeof lineId !== "string" || !Number.isInteger(index) || index < 0) {
      continue;
    }
    let boxes = byLine.get(lineId);
    if (!boxes) {
      boxes = new Map();
      byLine.set(lineId, boxes);
    }
    if (!boxes.has(index)) boxes.set(index, unit);
  }
  return byLine;
}

/** One serial box as the editor shows it. */
export type SerialBox = {
  index: number;
  /** What the box shows: the person's unconfirmed edit, else the unit's serial. */
  number: string;
  /** What the box's date shows: the person's edit, else the unit's date. */
  expirationDate: string | null;
  /** The saved unit in the box, as the last read found it. */
  unit:
    | { readableId: string | null; expirationDate: string | null }
    | undefined;
  /** The person changed this box's date and the read has not caught up. */
  dateEdited: boolean;
};

/**
 * A value the person entered in a box. It shows while the server holds one of
 * `bases`: the value it replaced, or an earlier value of the same edit whose
 * save landed while the person kept typing. Once the server holds anything
 * else, the server's value shows.
 */
export type SerialBoxEdit = { value: string; bases: string[] };

/** Per line, per box index. */
export type SerialBoxEdits = Record<string, Record<number, SerialBoxEdit>>;

const shownEdit = (edit: SerialBoxEdit | undefined, server: string) =>
  edit !== undefined && edit.bases.includes(server) ? edit.value : undefined;

/**
 * The edit after the person changes a box to `value` while the server holds
 * `server`. An edit still showing carries on, so a save of its earlier value
 * that lands later does not replace the newer one; an edit the server has
 * answered starts again from the server's value.
 */
export function nextBoxEdit(
  kept: SerialBoxEdit | undefined,
  value: string,
  server: string
): SerialBoxEdit {
  if (!kept || !kept.bases.includes(server)) return { value, bases: [server] };
  const bases = kept.bases.includes(kept.value)
    ? kept.bases
    : [...kept.bases, kept.value];
  return { value, bases };
}

/**
 * The edits less every one the server now shows. Once the server holds an
 * edit's value, the box is the server's again: a later change there (a unit
 * released, then its box back empty) is shown as it is, not covered by the
 * old edit. Returns `edits` itself when none is retired.
 */
export function retireShownEdits(
  edits: SerialBoxEdits,
  server: (lineId: string, index: number) => string
): SerialBoxEdits {
  let next: SerialBoxEdits | null = null;
  for (const [lineId, boxes] of Object.entries(edits)) {
    for (const [at, edit] of Object.entries(boxes)) {
      if (server(lineId, Number(at)) !== edit.value) continue;
      next ??= { ...edits };
      const { [Number(at)]: _retired, ...rest } = next[lineId] ?? {};
      next[lineId] = rest;
    }
  }
  return next ?? edits;
}

/**
 * The edits less those of a line's boxes from position `count` on: the
 * person lowered its received quantity to `count`, and those boxes go.
 */
export function dropBoxEditsFrom(
  edits: SerialBoxEdits,
  lineId: string,
  count: number
): SerialBoxEdits {
  const boxes = edits[lineId];
  if (!boxes) return edits;
  const kept = Object.fromEntries(
    Object.entries(boxes).filter(([at]) => Number(at) < count)
  );
  return { ...edits, [lineId]: kept };
}

/**
 * The boxes of a line: `quantity` of them, from the server's units with the
 * person's edits the server has not caught up with on top, so a reload never
 * overwrites a value being typed or saved.
 */
export function serialBoxesOf(args: {
  quantity: number | string;
  units:
    | ReadonlyMap<
        number,
        { readableId: string | null; expirationDate: string | null }
      >
    | undefined;
  serialEdits: Record<number, SerialBoxEdit> | undefined;
  dateEdits: Record<number, SerialBoxEdit> | undefined;
}): SerialBox[] {
  // A pending edit's quantity arrives as the submitted text. `Array.from`
  // takes whole boxes of it, as posting counts them.
  const requested = Number(args.quantity);
  const quantity = Number.isFinite(requested) ? Math.max(0, requested) : 0;
  return Array.from({ length: quantity }, (_, index) => {
    const unit = args.units?.get(index);
    const serverNumber = unit?.readableId ?? "";
    const serverDate = unit?.expirationDate ?? "";
    const editedDate = shownEdit(args.dateEdits?.[index], serverDate);
    return {
      index,
      number:
        shownEdit(args.serialEdits?.[index], serverNumber) ?? serverNumber,
      expirationDate: (editedDate ?? serverDate) || null,
      unit,
      dateEdited: editedDate !== undefined
    };
  });
}

/**
 * The date shown for new serials on a line: the one date its units share,
 * else none (each unit keeps its own).
 */
export function sharedLineDate(
  boxes: ReadonlyMap<number, { expirationDate: string | null }> | undefined
): string | null {
  if (!boxes) return null;
  const dates = new Set<string>();
  for (const unit of boxes.values()) {
    if (unit.expirationDate) dates.add(unit.expirationDate);
  }
  return dates.size === 1 ? [...dates][0] : null;
}

/**
 * The receipt editor's saves in flight and the edits that did not save, so
 * an action over the whole draft (importing serials) starts from what the
 * server holds. Keys name one edit: `serial:<line>:<index>`,
 * `quantity:<line>`, `properties:<line>`.
 */
export type ReceiptSaveTracker = ReturnType<typeof createReceiptSaveTracker>;

export function createReceiptSaveTracker() {
  const pending = new Map<string, number>();
  const failures = new Map<string, string>();
  const checks = new Map<string, () => string | null>();
  let idle: (() => void)[] = [];

  const wake = () => {
    if (pending.size > 0) return;
    const waiting = idle;
    idle = [];
    for (const resolve of waiting) resolve();
  };

  return {
    /** A save started. Each `begin` needs its own `end`. */
    begin(key: string) {
      pending.set(key, (pending.get(key) ?? 0) + 1);
    },
    /** A save that can only run once at a time (a fetcher) is in flight. */
    mark(key: string) {
      pending.set(key, 1);
    },
    /** A save ended: with the message it failed with, or null when it saved. */
    end(key: string, failure: string | null) {
      const left = (pending.get(key) ?? 1) - 1;
      if (left > 0) pending.set(key, left);
      else pending.delete(key);
      if (failure) failures.set(key, failure);
      else failures.delete(key);
      wake();
    },
    /** Forget a key whose editor is gone (a deleted line). */
    drop(prefix: string) {
      for (const map of [pending, failures, checks]) {
        for (const key of [...map.keys()]) {
          if (key.startsWith(prefix)) map.delete(key);
        }
      }
      wake();
    },
    /**
     * Registers a check `settle` runs last: the message when the person must
     * resolve something first (properties with no unit to hold them), else
     * null. Returns its removal.
     */
    check(key: string, read: () => string | null) {
      checks.set(key, read);
      return () => {
        if (checks.get(key) === read) checks.delete(key);
      };
    },
    get busy() {
      return pending.size > 0;
    },
    /**
     * Waits for every save in flight, then lists what did not save and what
     * still needs the person. `timeoutMs` bounds the wait.
     */
    async settle(timeoutMs: number): Promise<{
      problems: string[];
      timedOut: boolean;
    }> {
      let timedOut = false;
      if (pending.size > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            timedOut = true;
            idle = idle.filter((waiting) => waiting !== done);
            resolve();
          }, timeoutMs);
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          idle.push(done);
        });
      }
      const unresolved = [...checks.values()].flatMap((read) => {
        const message = read();
        return message ? [message] : [];
      });
      return { problems: [...failures.values(), ...unresolved], timedOut };
    }
  };
}

/** The columns a receipt serial import maps, in the order the person sees them. */
export const RECEIPT_SERIAL_IMPORT_FIELDS = [
  "partNumber",
  "serialNumber",
  "expirationDate"
] as const;
export type ReceiptSerialImportField =
  (typeof RECEIPT_SERIAL_IMPORT_FIELDS)[number];

// Headers suppliers use for each column, compared with case, spaces and
// punctuation removed ("S/N", "Part #").
const RECEIPT_SERIAL_IMPORT_HEADERS: Record<
  ReceiptSerialImportField,
  readonly string[]
> = {
  partNumber: [
    "partnumber",
    "partno",
    "part",
    "pn",
    "partid",
    "mfrpart",
    "mfrpartno",
    "mfrpartnumber",
    "mfrpn",
    "manufacturerpart",
    "manufacturerpartno",
    "manufacturerpartnumber",
    "mpn",
    "itemnumber",
    "itemno",
    "item",
    "itemid"
  ],
  serialNumber: ["serialnumber", "serialno", "serial", "sn", "sno"],
  expirationDate: [
    "expirationdate",
    "expiration",
    "expirydate",
    "expiry",
    "expires",
    "expdate",
    "exp",
    "bestbefore",
    "useby"
  ]
};

const headerKey = (header: string) =>
  header.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The receipt import's column for each field, matched in the browser from the
 * file's headers: no header is sent anywhere to be matched. A field keeps the
 * column `previous` gave it while that header is still in the file exactly
 * once; otherwise a header known for the field is taken when exactly one
 * usable header fits. A field two headers fit is `ambiguous`, left for the
 * person to choose. A header the file repeats is never used. A field the
 * person set to no column (`null`) stays without one.
 */
export function matchReceiptSerialImportHeaders(
  headers: readonly string[],
  previous: Partial<Record<ReceiptSerialImportField, string | null>> = {}
): {
  mapping: Partial<Record<ReceiptSerialImportField, string | null>>;
  ambiguous: ReceiptSerialImportField[];
} {
  const counts = new Map<string, number>();
  for (const header of headers.map((h) => h.trim()).filter(Boolean)) {
    counts.set(header, (counts.get(header) ?? 0) + 1);
  }
  const usable = [...counts].flatMap(([header, count]) =>
    count === 1 ? [header] : []
  );

  const mapping: Partial<Record<ReceiptSerialImportField, string | null>> = {};
  const used = new Set<string>();
  for (const field of RECEIPT_SERIAL_IMPORT_FIELDS) {
    if (previous[field] === null) {
      mapping[field] = null;
      continue;
    }
    const kept = previous[field]?.trim();
    if (kept && usable.includes(kept) && !used.has(kept)) {
      mapping[field] = kept;
      used.add(kept);
    }
  }

  const ambiguous: ReceiptSerialImportField[] = [];
  for (const field of RECEIPT_SERIAL_IMPORT_FIELDS) {
    if (mapping[field] !== undefined) continue;
    const known = RECEIPT_SERIAL_IMPORT_HEADERS[field];
    const fits = usable.filter(
      (header) => !used.has(header) && known.includes(headerKey(header))
    );
    if (fits.length === 1) {
      mapping[field] = fits[0];
      used.add(fits[0]);
    } else if (fits.length > 1) {
      ambiguous.push(field);
    }
  }
  return { mapping, ambiguous };
}

/**
 * Pure field-13 ("Conformity Details") builder for the AS9163 Certificate of
 * Conformance. `getCertificateOfConformanceData` (inventory.service.ts) loads
 * the inputs; this only turns them into the printed lines. No I/O.
 */

/**
 * Field 11: how much of the line each lot or serial ships. A Draft shipment's
 * lot is still whole (the post splits off what ships), so its own quantity is
 * the stock on hand, not the shipment; the line's shipped quantity is spread
 * over its entities in order instead. Posted, each entity is already the
 * shipped part and the spread changes nothing.
 */
export function shippedEntityQuantities<T extends { quantity: number }>(
  entities: T[],
  shippedQuantity: number
): Array<T & { shipped: number }> {
  let remaining = shippedQuantity;
  return entities.map((entity) => {
    const shipped = round(Math.max(Math.min(entity.quantity, remaining), 0));
    remaining = round(remaining - shipped);
    return { ...entity, shipped };
  });
}

/**
 * Field 10: the customer's part revision when the order line maps one, else
 * the item's — where an unset revision ('', '0', null) prints "N/C", exactly
 * as the first article report does.
 */
export function certificateLineRevision(
  customerPartRevision: string | null | undefined,
  itemRevision: string | null | undefined
): string {
  return (
    customerPartRevision || firstArticleItemRevision(itemRevision) || "N/C"
  );
}

export type ConformityDetailsInput = {
  /** Shipped lots/serials; only the ones with an expiration date print. */
  lots: { readableId: string; expirationDate: string | null }[];
  /** Latest approved FAI per shipped item. */
  fairs: { itemReadableId: string; fairId: string }[];
  lineage: CertificationLineageRow[];
  nonconformances: { nonConformanceId: string; disposition: string | null }[];
  statements: { id: string; name: string; content: string }[];
  reasonForUpdate: string | null;
  /** Formats a `YYYY-MM-DD` date for print. */
  formatDate: (date: string) => string;
};

export type ConformityDetails = {
  shelfLife: string[];
  fairs: string[];
  materialCertificates: string[];
  processCertificates: string[];
  concessions: string[];
  nonconformances: string[];
  statements: { name: string; content: string }[];
  reasonForUpdate: string | null;
};

/** The disposition that makes a nonconformance a concession (9163 field 13). */
const CONCESSION_DISPOSITION = "Use As Is";

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function certificateLine(row: CertificationLineageRow): string {
  const number = row.certificateNumber ?? "";
  const specification = row.specification ? `, ${row.specification}` : "";
  const supplier = row.supplierName ? ` (${row.supplierName})` : "";
  return `${row.name} — ${number}${specification}${supplier}`;
}

export function buildConformityDetails(
  input: ConformityDetailsInput
): ConformityDetails {
  const shelfLife = unique(
    input.lots.flatMap((lot) =>
      lot.expirationDate
        ? [`${lot.readableId}: expires ${input.formatDate(lot.expirationDate)}`]
        : []
    )
  );

  const fairs = unique(
    input.fairs.map((fair) => `${fair.itemReadableId}: ${fair.fairId}`)
  );

  const certified = input.lineage.filter((row) => !row.missing);
  const materialCertificates = unique(
    certified.filter((row) => row.kind === "Material").map(certificateLine)
  );
  const processCertificates = unique(
    certified.filter((row) => row.kind !== "Material").map(certificateLine)
  );

  const concessions: string[] = [];
  const nonconformances: string[] = [];
  for (const ncr of input.nonconformances) {
    if (ncr.disposition === CONCESSION_DISPOSITION) {
      concessions.push(`${ncr.nonConformanceId}: ${CONCESSION_DISPOSITION}`);
    } else {
      nonconformances.push(
        ncr.disposition
          ? `${ncr.nonConformanceId}: ${ncr.disposition}`
          : ncr.nonConformanceId
      );
    }
  }

  const seenStatements = new Set<string>();
  const statements: { name: string; content: string }[] = [];
  for (const statement of input.statements) {
    if (seenStatements.has(statement.id)) continue;
    seenStatements.add(statement.id);
    statements.push({ name: statement.name, content: statement.content });
  }

  return {
    shelfLife,
    fairs,
    materialCertificates,
    processCertificates,
    concessions: unique(concessions),
    nonconformances: unique(nonconformances),
    statements,
    reasonForUpdate: input.reasonForUpdate?.trim() || null
  };
}

/**
 * The customer ship-to a certificate prints (AS9163 field 6), by the same rule
 * as the sales rules' `resolveSalesOrderShipTo`: a drop shipment goes to the
 * order shipment's location — never the header's, and null rather than a
 * fallback when it is missing, since the header is a different address.
 */
export function salesOrderShipToLocationId(
  order: { customerLocationId: string | null } | null,
  orderShipment: {
    dropShipment: boolean | null;
    customerLocationId: string | null;
  } | null
): string | null {
  if (orderShipment?.dropShipment) {
    return orderShipment.customerLocationId ?? null;
  }
  return order?.customerLocationId ?? null;
}

/**
 * The one sales order whose ship-to an invoice-posted shipment can print. A
 * sales invoice has no ship-to of its own (its `locationId` is our warehouse,
 * `invoiceCustomerLocationId` the bill-to): only order-derived lines that all
 * come from ONE order name a destination. Standalone or mixed-order invoices
 * print no address rather than a wrong one.
 */
export function invoiceShipToSalesOrderId(
  invoiceLineSalesOrderIds: readonly (string | null)[]
): string | null {
  const orderIds = new Set(
    invoiceLineSalesOrderIds.filter((id): id is string => !!id)
  );
  return orderIds.size === 1 ? [...orderIds][0] : null;
}
