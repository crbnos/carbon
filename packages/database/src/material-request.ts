// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Material request building blocks shared by the ERP operations and the MES
// route. The MES reaches the ERP only through postings, so they live here.
// Resolving a request moves stock, so it is the ERP posting
// `resolveMaterialRequest`, not a building block.
//
// No API caller updates a request (its policy has no update), so dismissing
// and cancelling take the service role's client. Who may do it is the
// caller's check: an inventory editor dismisses; cancelling matches the
// requester in the write itself.

import type { SupabaseClient } from "@supabase/supabase-js";
import { materialRequestStatus } from "./lifecycle/materialRequest.ts";
import type { Database } from "./types.ts";

/**
 * What delivering a request does to its job:
 * - `issue`: the part is drawn from a bin and issued to the job's own line.
 * - `extra`: the job does not list the part; it is drawn from a bin and added
 *   to the job as an unplanned material.
 * - `bring`: the feeder brings it and resolves the request; no stock moves.
 *   A tool or fixture is lent rather than used up, a part the job makes comes
 *   from its maker, and a serial or batch part with no unit to go into is
 *   scanned in at the station.
 *
 * A serial or batch part is issued (or added) like any other once the request
 * names its unit: the lots the feeder scans go into that unit.
 * - `close`: the request names no part, so it only closes.
 */
export type MaterialRequestDelivery = "issue" | "extra" | "bring" | "close";

type Enums = Database["public"]["Enums"];

export type MaterialRequestDeliveryInput = {
  item: {
    id: string;
    type: Enums["itemType"];
    itemTrackingType: Enums["itemTrackingType"];
  } | null;
  /** The job material line the request names, as it is now. */
  line: { itemId: string; methodType: Enums["methodType"] } | null;
  /** Whether the request names the unit a serial or batch goes into. */
  hasUnit: boolean;
};

/** Item types lent to a station and handed back: never issued to a job. */
const LENT_ITEM_TYPES: ReadonlySet<Enums["itemType"]> = new Set([
  "Tool",
  "Fixture"
]);

/**
 * How a request is delivered. The ERP posting refuses what it rules out, and
 * every MES screen says what it will do, so the two cannot disagree.
 */
export function materialRequestDelivery({
  item,
  line,
  hasUnit
}: MaterialRequestDeliveryInput): MaterialRequestDelivery {
  if (!item) return "close";
  if (item.itemTrackingType === "Non-Inventory") return "bring";
  if (LENT_ITEM_TYPES.has(item.type)) return "bring";
  if (item.itemTrackingType !== "Inventory" && !hasUnit) return "bring";
  // A line since changed to another part no longer plans this one.
  const planned = line?.itemId === item.id ? line : null;
  if (!planned) return "extra";
  if (planned.methodType === "Make to Order") return "bring";
  return "issue";
}

export async function createMaterialRequest(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    userId: string;
    jobOperationId: string;
    itemId?: string | null;
    /** The job's own material line the item was picked from. */
    jobMaterialId?: string | null;
    quantity?: number | null;
    note?: string | null;
    fallbackLocationId?: string | null;
    /**
     * The unit a serial or batch part goes into, as the caller resolved it
     * for the operation (`resolveWorkUnit`); kept only with an item.
     */
    parentTrackedEntityId?: string | null;
  }
): Promise<{ data: { id: string } | null; error: string | null }> {
  const itemId = args.itemId || null;
  const jobMaterialId = (itemId && args.jobMaterialId) || null;
  const note = args.note?.trim() || null;
  // A request for something off the list has only its note to say what.
  if (!itemId && !note) return { data: null, error: "Describe what you need" };
  if (args.quantity != null && !(args.quantity > 0)) {
    return { data: null, error: "Ask for a quantity above zero" };
  }

  const operation = await client
    .from("jobOperation")
    .select("id, jobId, workCenterId, workCenter(locationId)")
    .eq("id", args.jobOperationId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (operation.error) return { data: null, error: operation.error.message };
  if (!operation.data) return { data: null, error: "Operation not found" };

  // Neither check needs the other's answer, so they run together. The resolve
  // issues to the line, so it must be this job's line for the item asked for.
  const [item, material] = await Promise.all([
    itemId
      ? client
          .from("item")
          .select("id")
          .eq("id", itemId)
          .eq("companyId", args.companyId)
          .maybeSingle()
      : null,
    jobMaterialId
      ? client
          .from("jobMaterial")
          .select("id")
          .eq("id", jobMaterialId)
          .eq("companyId", args.companyId)
          .eq("jobId", operation.data.jobId)
          .eq("itemId", itemId!)
          .maybeSingle()
      : null
  ]);
  if (item?.error) return { data: null, error: item.error.message };
  if (item && !item.data) return { data: null, error: "Item not found" };
  if (material?.error) return { data: null, error: material.error.message };
  if (material && !material.data) {
    return { data: null, error: "That material is not on this job" };
  }

  const locationId =
    operation.data.workCenter?.locationId ?? args.fallbackLocationId ?? null;
  if (!locationId) return { data: null, error: "No location" };

  const inserted = await client
    .from("materialRequest")
    .insert({
      companyId: args.companyId,
      locationId,
      workCenterId: operation.data.workCenterId,
      jobOperationId: operation.data.id,
      itemId,
      jobMaterialId,
      parentTrackedEntityId: (itemId && args.parentTrackedEntityId) || null,
      quantity: args.quantity ?? null,
      note,
      createdBy: args.userId
    })
    .select("id")
    .single();
  if (inserted.error) return { data: null, error: inserted.error.message };
  return { data: inserted.data, error: null };
}

/**
 * Dismisses an open material request: nothing is delivered, and `reason`
 * records why. Moves only from Open, so a second dismissal is
 * refused rather than overwriting the first reason.
 */
export async function dismissMaterialRequest(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    userId: string;
    materialRequestId: string;
    reason: string;
    /** When it is dismissed: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
  }
): Promise<{ data: { id: string } | null; error: string | null }> {
  const reason = args.reason.trim();
  if (!reason) return { data: null, error: "Say why the request is dismissed" };

  const dismissed = await client
    .from("materialRequest")
    .update({
      status: "Dismissed",
      dismissedReason: reason,
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .in("status", materialRequestStatus.from("Dismissed", ["Open"]))
    .select("id")
    .maybeSingle();
  if (dismissed.error) return { data: null, error: dismissed.error.message };
  if (dismissed.data) return { data: dismissed.data, error: null };
  return explainRefusal(client, args, "Dismissed");
}

/**
 * Cancels one of the caller's own open material requests, as a requester
 * cancels a purchase requisition. Nothing is delivered. Another person's
 * request is refused as if it were not there.
 */
export async function cancelMaterialRequest(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    userId: string;
    materialRequestId: string;
    /** When it is cancelled: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
  }
): Promise<{ data: { id: string } | null; error: string | null }> {
  const cancelled = await client
    .from("materialRequest")
    .update({
      status: "Cancelled",
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId)
    .eq("createdBy", args.userId)
    .in("status", materialRequestStatus.from("Cancelled", ["Open"]))
    .select("id")
    .maybeSingle();
  if (cancelled.error) return { data: null, error: cancelled.error.message };
  if (cancelled.data) return { data: cancelled.data, error: null };
  return explainRefusal(
    client,
    { ...args, createdBy: args.userId },
    "Cancelled"
  );
}

/** The refusal for a request that is not there, or not the caller's. */
export const MATERIAL_REQUEST_NOT_FOUND = "Material request not found";

/** Nothing changed: says where the request went, or that it is not there. */
async function explainRefusal(
  client: SupabaseClient<Database>,
  args: { companyId: string; materialRequestId: string; createdBy?: string },
  to: Database["public"]["Enums"]["materialRequestStatus"]
): Promise<{ data: null; error: string }> {
  let query = client
    .from("materialRequest")
    .select("status")
    .eq("id", args.materialRequestId)
    .eq("companyId", args.companyId);
  if (args.createdBy) query = query.eq("createdBy", args.createdBy);
  const current = await query.maybeSingle();
  if (current.error) return { data: null, error: current.error.message };
  return {
    data: null,
    error: current.data
      ? materialRequestStatus.refusal(current.data.status, to)
      : MATERIAL_REQUEST_NOT_FOUND
  };
}
