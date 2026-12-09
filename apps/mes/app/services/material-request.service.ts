// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { searchFilter } from "@carbon/utils/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

const ITEM_COLUMNS = "id, readableIdWithRevision, name, thumbnailPath, type";

/** Something an operator can ask for. */
export type RequestableItem = Pick<
  Database["public"]["Tables"]["item"]["Row"],
  "id" | "readableIdWithRevision" | "name" | "thumbnailPath" | "type"
> & {
  /** The job's own material line for the item: a resolve issues to it. */
  jobMaterialId?: string;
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
      `jobMakeMethod(jobMaterial!jobMaterial_jobMakeMethodId_fkey(id, kit, item(${ITEM_COLUMNS}), kitMethods:jobMakeMethod!jobMakeMethod_parentMaterialId_fkey(id))), jobOperationTool(item:toolId(${ITEM_COLUMNS}))`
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
        .select(`item(${ITEM_COLUMNS})`)
        .in("jobMakeMethodId", kitMethodIds)
        .eq("companyId", args.companyId)
        .neq("methodType", "Make to Order")
    : { data: [], error: null };
  if (components.error) return { data: null, error: components.error.message };

  // Keyed by item: a part can sit on several material lines. The first of
  // the job's own lines is the one a resolve issues to.
  const items = new Map<string, RequestableItem>();
  for (const { item } of [
    ...(components.data as { item: RequestableItem | null }[]),
    ...(own?.jobOperationTool ?? [])
  ]) {
    if (item) items.set(item.id, item);
  }
  for (const material of materials) {
    if (material.item && !items.get(material.item.id)?.jobMaterialId) {
      items.set(material.item.id, {
        ...material.item,
        jobMaterialId: material.id
      });
    }
  }
  return { data: [...items.values()], error: null };
}

/** The most catalog items one search returns: the operator narrows by typing. */
const CATALOG_LIMIT = 25;

/**
 * The company's consumables and tools, for what a job does not list. `search`
 * matches the part number, as shown, or the description.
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
    .in("type", ["Consumable", "Tool"])
    .order("name")
    .order("id")
    .limit(CATALOG_LIMIT);
  const search = args.search.trim();
  return search
    ? catalog.or(searchFilter(["readableIdWithRevision", "name"], search))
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
      `id, note, quantity, createdAt, item(${ITEM_COLUMNS}, itemTrackingType, unitOfMeasureCode), workCenter(name), jobOperation(description, job(jobId)), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl)`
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
  return client
    .from("materialRequest")
    .select(
      `id, status, note, quantity, createdAt, updatedAt, deliveredQuantity, dismissedReason, item(${ITEM_COLUMNS}, unitOfMeasureCode), workCenter(name), jobOperation(description, job(jobId)), storageUnit(name), requester:user!materialRequest_createdBy_fkey(fullName, avatarUrl), closedBy:user!materialRequest_updatedBy_fkey(fullName)`
    )
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .eq("status", args.status)
    .order("updatedAt", { ascending: false })
    .order("id")
    .limit(HISTORY_LIMIT);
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

/**
 * The warehouse bins holding the items of a location's open requests, fullest
 * first: one read for the whole board. `itemId` narrows it to one item.
 */
export function getMaterialRequestBins(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string; itemId?: string }
) {
  const bins = client.rpc("get_material_request_bins", {
    p_company_id: args.companyId,
    p_location_id: args.locationId
  });
  return args.itemId ? bins.eq("itemId", args.itemId) : bins;
}

/** Groups the bin rows by item, keeping their order. */
export function binsByItem(
  rows: ({ itemId: string } & MaterialRequestBin)[]
): Record<string, MaterialRequestBin[]> {
  const byItem: Record<string, MaterialRequestBin[]> = {};
  for (const { itemId, storageUnitId, storageUnitName, quantity } of rows) {
    (byItem[itemId] ??= []).push({
      storageUnitId,
      storageUnitName,
      quantity: Number(quantity)
    });
  }
  return byItem;
}

/**
 * The open request a line feeder delivers, with its item's tracking and how
 * much was asked for.
 */
export function getOpenMaterialRequest(
  client: SupabaseClient<Database>,
  args: { companyId: string; materialRequestId: string }
) {
  return client
    .from("materialRequest")
    .select(
      "id, quantity, locationId, item(id, readableIdWithRevision, name, itemTrackingType, unitOfMeasureCode)"
    )
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .eq("status", "Open")
    .maybeSingle();
}

/** The most bins the stock form offers; a location past it is searched by name. */
const SHELF_LIMIT = 500;

/**
 * Where a feeder may put stock of an item at a location before delivering it:
 * the active, nettable warehouse bins (not lineside), and the item's default
 * bin there. Read only when the feeder opens the stock form.
 */
export async function getStockShelves(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string; itemId: string }
) {
  const [shelves, pickMethod] = await Promise.all([
    client
      .from("storageUnit")
      .select("id, name")
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("active", true)
      .eq("effectiveNettable", true)
      .is("workCenterId", null)
      .order("name")
      .order("id")
      .limit(SHELF_LIMIT),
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
  const defaultStorageUnitId = pickMethod.data?.defaultStorageUnitId ?? null;
  return {
    data: {
      shelves: shelves.data,
      // A default bin that is lineside or inactive is not offered.
      defaultStorageUnitId: shelves.data.some(
        (s) => s.id === defaultStorageUnitId
      )
        ? defaultStorageUnitId
        : null
    },
    error: null
  };
}
