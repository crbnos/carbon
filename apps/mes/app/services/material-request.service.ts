// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { fetchAllRecords } from "@carbon/database";
import {
  type MaterialRequestDelivery,
  materialRequestDelivery
} from "@carbon/database/material-request";
import { searchFilter } from "@carbon/utils/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

const ITEM_COLUMNS =
  "id, readableIdWithRevision, name, thumbnailPath, type, itemTrackingType, unitOfMeasureCode";

type CatalogItem = Pick<
  Database["public"]["Tables"]["item"]["Row"],
  | "id"
  | "readableIdWithRevision"
  | "name"
  | "thumbnailPath"
  | "type"
  | "itemTrackingType"
  | "unitOfMeasureCode"
>;

type MethodType = Database["public"]["Enums"]["methodType"];

/** Something an operator can ask for, and what delivering it will do. */
export type RequestableItem = CatalogItem & {
  /** The job's own material line for the item: a resolve issues to it. */
  jobMaterialId?: string;
  delivery: MaterialRequestDelivery;
};

/**
 * An item as a request for it would be delivered, from `line` if any.
 * `hasUnit`: the request will name the unit a serial or batch goes into, as
 * one raised at a station outside a batched run does.
 */
function requestable(
  item: CatalogItem,
  line: { id: string; methodType: MethodType } | null,
  hasUnit: boolean
): RequestableItem {
  return {
    ...item,
    ...(line ? { jobMaterialId: line.id } : {}),
    delivery: materialRequestDelivery({
      item,
      line: line ? { itemId: item.id, methodType: line.methodType } : null,
      hasUnit
    })
  };
}

/**
 * What the job itself calls for at an operation: its make method's materials,
 * the components of the kits among them, and the operation's tools.
 */
export async function getJobRequestItems(
  client: SupabaseClient<Database>,
  args: { companyId: string; jobOperationId: string }
): Promise<{ data: RequestableItem[] | null; error: string | null }> {
  const operation = await client
    .from("jobOperation")
    .select(
      `jobOperationBatchId, jobMakeMethod(jobMaterial!jobMaterial_jobMakeMethodId_fkey(id, kit, methodType, item(${ITEM_COLUMNS}), kitMethods:jobMakeMethod!jobMakeMethod_parentMaterialId_fkey(id))), jobOperationTool(item:toolId(${ITEM_COLUMNS}))`
    )
    .eq("id", args.jobOperationId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (operation.error) return { data: null, error: operation.error.message };

  type Line = { id: string; methodType: MethodType; item: CatalogItem | null };
  // The embed's type is too deep for PostgREST's parser to infer.
  const own = operation.data as {
    jobOperationBatchId: string | null;
    jobMakeMethod: {
      jobMaterial: (Line & { kit: boolean; kitMethods: { id: string }[] })[];
    } | null;
    jobOperationTool: { item: CatalogItem | null }[];
  } | null;
  const materials = own?.jobMakeMethod?.jobMaterial ?? [];

  const kitMethodIds = materials.flatMap((material) =>
    material.kit ? material.kitMethods.map((method) => method.id) : []
  );
  const components = kitMethodIds.length
    ? await client
        .from("jobMaterial")
        .select(`id, methodType, item(${ITEM_COLUMNS})`)
        .in("jobMakeMethodId", kitMethodIds)
        .eq("companyId", args.companyId)
        .neq("methodType", "Make to Order")
    : { data: [], error: null };
  if (components.error) return { data: null, error: components.error.message };

  // Keyed by item: a part can sit on several material lines. A delivery
  // issues to the first line that lists it, the job's own before a kit's; a
  // tool has no line, and is only brought.
  // A batched run's request names no unit (`material-request.new.tsx`).
  const hasUnit = !own?.jobOperationBatchId;
  const items = new Map<string, RequestableItem>();
  for (const line of [...materials, ...(components.data as Line[])]) {
    if (line.item && !items.has(line.item.id)) {
      items.set(line.item.id, requestable(line.item, line, hasUnit));
    }
  }
  for (const { item } of own?.jobOperationTool ?? []) {
    if (item && !items.has(item.id))
      items.set(item.id, requestable(item, null, hasUnit));
  }
  return { data: [...items.values()], error: null };
}

/** The most catalog items one search returns: the operator narrows by typing. */
const CATALOG_LIMIT = 25;

/** Item types a station can ask the floor for: anything physical. */
const REQUESTABLE_TYPES: Database["public"]["Enums"]["itemType"][] = [
  "Part",
  "Material",
  "Consumable",
  "Tool",
  "Fixture"
];

/**
 * The company's stock, for what a job does not list. `search` matches the
 * part number or the name: both have trigram indexes, so the `or` can use
 * them together.
 */
export async function searchRequestCatalog(
  client: SupabaseClient<Database>,
  args: { companyId: string; search: string }
): Promise<{ data: RequestableItem[] | null; error: string | null }> {
  const catalog = client
    .from("item")
    .select(ITEM_COLUMNS)
    .eq("companyId", args.companyId)
    .eq("active", true)
    .in("type", REQUESTABLE_TYPES)
    .order("name")
    .order("id")
    .limit(CATALOG_LIMIT);
  const search = args.search.trim();
  const found = await (search
    ? catalog.or(searchFilter(["readableId", "name"], search))
    : catalog);
  if (found.error) return { data: null, error: found.error.message };
  // Off the job's list: an extra part, or brought. A station's request names
  // its unit; only a batched run's does not, and the catalog is not per run.
  return {
    data: found.data.map((item) => requestable(item, null, true)),
    error: null
  };
}

/** The most requests the board shows: the oldest are the ones to work. */
const BOARD_LIMIT = 200;

/** The open requests at a location, oldest first: the water spider's list. */
export function getOpenMaterialRequests(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  return client
    .from("materialRequest")
    .select(
      `id, note, quantity, createdAt, parentTrackedEntityId, unit:trackedEntity(readableId), item(${ITEM_COLUMNS}), jobMaterial(itemId, methodType), workCenter(name), jobOperation(description, job(jobId)), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl)`
    )
    .eq("status", "Open")
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .order("createdAt")
    .order("id")
    .limit(BOARD_LIMIT);
}

export type OpenMaterialRequest = NonNullable<
  Awaited<ReturnType<typeof getOpenMaterialRequests>>["data"]
>[number];

/** The most closed requests the history shows: the latest are what is asked about. */
const HISTORY_LIMIT = 100;

/**
 * A location's requests of one closed status, most recently closed first, with
 * what was delivered from where, why one was dismissed, and who closed it.
 */
export function getClosedMaterialRequests(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    status: Exclude<
      Database["public"]["Enums"]["materialRequestStatus"],
      "Open"
    >;
  }
) {
  return (
    client
      .from("materialRequest")
      .select(
        `id, status, note, quantity, createdAt, updatedAt, deliveredQuantity, dismissedReason, unit:trackedEntity(readableId), item(${ITEM_COLUMNS}), workCenter(name), jobOperation(description, job(jobId)), storageUnit(name), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl), closedBy:user!materialRequest_updatedBy_fkey(fullName)`
      )
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("status", args.status)
      // The order of materialRequest_history_idx. Closing stamps updatedAt,
      // so a closed request always has one.
      .order("updatedAt", { ascending: false })
      .order("id", { ascending: false })
      .limit(HISTORY_LIMIT)
  );
}

export type ClosedMaterialRequest = NonNullable<
  Awaited<ReturnType<typeof getClosedMaterialRequests>>["data"]
>[number];

/** The most of their own open requests an operator sees at one operation. */
const MINE_LIMIT = 20;

/** The caller's open requests at an operation, newest first: theirs to cancel. */
export function getMyOpenMaterialRequests(
  client: SupabaseClient<Database>,
  args: { companyId: string; userId: string; jobOperationId: string }
) {
  return client
    .from("materialRequest")
    .select(
      "id, note, quantity, createdAt, item(readableIdWithRevision, name, unitOfMeasureCode)"
    )
    .eq("companyId", args.companyId)
    .eq("jobOperationId", args.jobOperationId)
    .eq("createdBy", args.userId)
    .eq("status", "Open")
    .order("createdAt", { ascending: false })
    .order("id")
    .limit(MINE_LIMIT);
}

export type MyOpenMaterialRequest = NonNullable<
  Awaited<ReturnType<typeof getMyOpenMaterialRequests>>["data"]
>[number];

export function getOpenMaterialRequestCount(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  return client
    .from("materialRequest")
    .select("id", { count: "exact", head: true })
    .eq("status", "Open")
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId);
}

/** A warehouse bin holding a requested item, and how much of it. */
export type MaterialRequestBin = {
  storageUnitId: string;
  storageUnitName: string;
  quantity: number;
};

/** An item's bins, fullest first, and how many bins hold it in all. */
export type MaterialRequestBins = { bins: MaterialRequestBin[]; count: number };

type BinRow = { itemId: string; binCount: number } & MaterialRequestBin;

/**
 * The warehouse bins holding the items of a location's open requests, fullest
 * first. The board passes `binsPerItem`, so a part in many bins costs it a
 * few rows; a delivery passes `itemId` and reads every bin of that part.
 * Paged, so neither stops at PostgREST's row cap.
 */
export function getMaterialRequestBins(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    itemId?: string;
    binsPerItem?: number;
  }
) {
  return fetchAllRecords<BinRow>(() =>
    client.rpc("get_material_request_bins", {
      p_company_id: args.companyId,
      p_location_id: args.locationId,
      p_item_id: args.itemId,
      p_bins_per_item: args.binsPerItem
    })
  );
}

/** A serial or batch a line feeder may deliver, in the warehouse bin it is in. */
export type MaterialRequestLot = {
  trackedEntityId: string;
  readableId: string | null;
  expirationDate: string | null;
  storageUnitId: string;
  storageUnitName: string;
  quantity: number;
};

/**
 * The Available serials or batches of an item in a location's warehouse bins,
 * soonest to expire first: what a delivery scans against. Paged past
 * PostgREST's row cap.
 */
export function getMaterialRequestLots(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string; itemId: string }
) {
  return fetchAllRecords<MaterialRequestLot>(() =>
    client.rpc("get_material_request_lots", {
      p_company_id: args.companyId,
      p_location_id: args.locationId,
      p_item_id: args.itemId
    })
  );
}

/** Groups the bin rows by item, keeping their order. */
export function binsByItem(
  rows: BinRow[]
): Record<string, MaterialRequestBins> {
  const byItem: Record<string, MaterialRequestBins> = {};
  for (const { itemId, binCount, ...bin } of rows) {
    const entry = (byItem[itemId] ??= { bins: [], count: Number(binCount) });
    entry.bins.push({
      storageUnitId: bin.storageUnitId,
      storageUnitName: bin.storageUnitName,
      quantity: Number(bin.quantity)
    });
  }
  return byItem;
}

/**
 * The request a line feeder is delivering, whatever became of it: a second
 * feeder's open dialog says who delivered, dismissed or cancelled it.
 */
export function getMaterialRequestForDelivery(
  client: SupabaseClient<Database>,
  args: { companyId: string; materialRequestId: string }
) {
  return client
    .from("materialRequest")
    .select(
      "id, status, quantity, note, locationId, deliveredQuantity, parentTrackedEntityId, unit:trackedEntity(readableId), dismissedReason, updatedAt, item(id, readableIdWithRevision, name, type, itemTrackingType, unitOfMeasureCode), jobMaterial(itemId, methodType), workCenter(name), jobOperation(job(jobId)), storageUnit(name), closedBy:user!materialRequest_updatedBy_fkey(fullName)"
    )
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .maybeSingle();
}

type MaterialRequestRead = NonNullable<
  Awaited<ReturnType<typeof getMaterialRequestForDelivery>>["data"]
>;

/** A request as its delivery dialog shows it; how it is delivered comes beside it. */
export type MaterialRequestForDelivery = Omit<
  MaterialRequestRead,
  "jobMaterial"
>;

/**
 * The request a delivery dialog shows, and how it is delivered: decided here,
 * by the rule the ERP posting follows, so the dialog only shows it.
 */
export function deliveryView({
  jobMaterial,
  ...request
}: MaterialRequestRead): {
  request: MaterialRequestForDelivery;
  delivery: MaterialRequestDelivery;
} {
  return {
    request,
    delivery: materialRequestDelivery({
      item: request.item,
      line: jobMaterial,
      hasUnit: !!request.parentTrackedEntityId
    })
  };
}

/**
 * The most bins the stock form lists at once. Past it, the feeder types and
 * the server searches (`search`).
 */
const SHELF_LIMIT = 100;

/**
 * Where a feeder may put stock of an item at a location before delivering it:
 * the active warehouse bins whose name matches `search`, and the item's
 * default bin there, which is always offered. A warehouse bin is one a
 * delivery takes from (`get_warehouse_storage_unit_ids`): nettable, and not
 * lineside, itself or through a parent.
 */
export async function getStockShelves(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    itemId: string;
    search?: string;
  }
) {
  const activeBins = () =>
    client
      .from("storageUnit")
      .select("id, name")
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("active", true)
      .eq("effectiveNettable", true)
      .is("workCenterId", null);
  const term = args.search?.trim();
  const page = activeBins().order("name").order("id").limit(SHELF_LIMIT);
  const [shelves, pickMethod] = await Promise.all([
    term ? page.or(searchFilter(["name"], term)) : page,
    client
      .from("pickMethod")
      .select("defaultStorageUnitId")
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("itemId", args.itemId)
      .maybeSingle()
  ]);
  if (shelves.error) return { data: null, error: shelves.error };
  if (pickMethod.error) return { data: null, error: pickMethod.error };

  // The page of names, or the search, may leave the default bin out: it is
  // read on its own with the same filters and kept first, so the preselected
  // value has its name.
  const defaultId = pickMethod.data?.defaultStorageUnitId ?? null;
  let candidates = shelves.data;
  if (defaultId && !candidates.some((shelf) => shelf.id === defaultId)) {
    const defaultShelf = await activeBins().eq("id", defaultId).maybeSingle();
    if (defaultShelf.error) return { data: null, error: defaultShelf.error };
    if (defaultShelf.data) candidates = [defaultShelf.data, ...candidates];
  }
  if (candidates.length === 0) {
    return { data: { shelves: [], defaultStorageUnitId: null }, error: null };
  }

  // A bin under a station's lineside parent inherits it: one read for all.
  const warehouse = await client.rpc("get_warehouse_storage_unit_ids", {
    p_storage_unit_ids: candidates.map((shelf) => shelf.id)
  });
  if (warehouse.error) return { data: null, error: warehouse.error };
  const warehouseIds = new Set(warehouse.data.map((row) => row.storageUnitId));
  const offered = candidates.filter((shelf) => warehouseIds.has(shelf.id));
  return {
    data: {
      shelves: offered,
      defaultStorageUnitId:
        defaultId && warehouseIds.has(defaultId) ? defaultId : null
    },
    error: null
  };
}

/**
 * Just what deciding about a request's stock needs: whether it is open, its
 * part and its location.
 */
export function getMaterialRequestStockScope(
  client: SupabaseClient<Database>,
  args: { companyId: string; materialRequestId: string }
) {
  return client
    .from("materialRequest")
    .select("status, itemId, locationId")
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .maybeSingle();
}
