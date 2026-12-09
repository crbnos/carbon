// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { fetchAllRecords } from "@carbon/database";
import { searchFilter } from "@carbon/utils/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

const ITEM_COLUMNS =
  "id, readableIdWithRevision, name, thumbnailPath, type, itemTrackingType, unitOfMeasureCode";

/** Something an operator can ask for. */
export type RequestableItem = Pick<
  Database["public"]["Tables"]["item"]["Row"],
  | "id"
  | "readableIdWithRevision"
  | "name"
  | "thumbnailPath"
  | "type"
  | "itemTrackingType"
  | "unitOfMeasureCode"
> & {
  /** The job's own material line for the item: a resolve issues to it. */
  jobMaterialId?: string;
  /** How that line gets the part: a part the job makes is only brought. */
  methodType?: Database["public"]["Enums"]["methodType"];
};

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
      `jobMakeMethod(jobMaterial!jobMaterial_jobMakeMethodId_fkey(id, kit, methodType, item(${ITEM_COLUMNS}), kitMethods:jobMakeMethod!jobMakeMethod_parentMaterialId_fkey(id))), jobOperationTool(item:toolId(${ITEM_COLUMNS}))`
    )
    .eq("id", args.jobOperationId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (operation.error) return { data: null, error: operation.error.message };

  // The embed's type is too deep for PostgREST's parser to infer.
  const own = operation.data as {
    jobMakeMethod: {
      jobMaterial: {
        id: string;
        kit: boolean;
        methodType: Database["public"]["Enums"]["methodType"];
        item: RequestableItem | null;
        kitMethods: { id: string }[];
      }[];
    } | null;
    jobOperationTool: { item: RequestableItem | null }[];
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
  const items = new Map<string, RequestableItem>();
  const lines = [
    ...materials,
    ...(components.data as {
      id: string;
      methodType: Database["public"]["Enums"]["methodType"];
      item: RequestableItem | null;
    }[])
  ];
  for (const line of lines) {
    if (line.item && !items.has(line.item.id)) {
      items.set(line.item.id, {
        ...line.item,
        jobMaterialId: line.id,
        methodType: line.methodType
      });
    }
  }
  for (const { item } of own?.jobOperationTool ?? []) {
    if (item && !items.has(item.id)) items.set(item.id, item);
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
export function searchRequestCatalog(
  client: SupabaseClient<Database>,
  args: { companyId: string; search: string }
) {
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
  return search
    ? catalog.or(searchFilter(["readableId", "name"], search))
    : catalog;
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
      `id, note, quantity, createdAt, item(${ITEM_COLUMNS}), jobMaterial(itemId, methodType), workCenter(name), jobOperation(description, job(jobId)), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl)`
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
        `id, status, note, quantity, createdAt, updatedAt, deliveredQuantity, dismissedReason, item(${ITEM_COLUMNS}), workCenter(name), jobOperation(description, job(jobId)), storageUnit(name), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl), closedBy:user!materialRequest_updatedBy_fkey(fullName)`
      )
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("status", args.status)
      // A row closed before updatedAt was stamped has none; it is the oldest.
      .order("updatedAt", { ascending: false, nullsFirst: false })
      .order("id")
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
      "id, status, quantity, note, locationId, deliveredQuantity, dismissedReason, updatedAt, item(id, readableIdWithRevision, name, type, itemTrackingType, unitOfMeasureCode), jobMaterial(itemId, methodType), workCenter(name), jobOperation(job(jobId)), storageUnit(name), closedBy:user!materialRequest_updatedBy_fkey(fullName)"
    )
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .maybeSingle();
}

export type MaterialRequestForDelivery = NonNullable<
  Awaited<ReturnType<typeof getMaterialRequestForDelivery>>["data"]
>;

/**
 * The most bins the stock form lists at once. Past it, the feeder types and
 * the server searches (`search`).
 */
const SHELF_LIMIT = 100;

/**
 * Where a feeder may put stock of an item at a location before delivering it:
 * the active, nettable warehouse bins (not lineside) whose name matches
 * `search`, and the item's default bin there, which is always offered.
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
  const warehouseBins = () =>
    client
      .from("storageUnit")
      .select("id, name")
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("active", true)
      .eq("effectiveNettable", true)
      .is("workCenterId", null);
  const term = args.search?.trim();
  const page = warehouseBins().order("name").order("id").limit(SHELF_LIMIT);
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

  const defaultId = pickMethod.data?.defaultStorageUnitId ?? null;
  const shown = shelves.data;
  if (!defaultId || shown.some((shelf) => shelf.id === defaultId)) {
    return {
      data: { shelves: shown, defaultStorageUnitId: defaultId },
      error: null
    };
  }
  // The page of names, or the search, left the default bin out. It is read on
  // its own with the same filters, so a lineside or inactive one is not
  // offered, and kept in the list so the preselected value has its name.
  const defaultShelf = await warehouseBins().eq("id", defaultId).maybeSingle();
  if (defaultShelf.error) return { data: null, error: defaultShelf.error };
  return {
    data: {
      shelves: defaultShelf.data ? [defaultShelf.data, ...shown] : shown,
      defaultStorageUnitId: defaultShelf.data?.id ?? null
    },
    error: null
  };
}
