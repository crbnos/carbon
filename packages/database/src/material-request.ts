// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Material request building blocks shared by the ERP operations and the MES
// route. The MES reaches the ERP only through postings, so they live here.
// Resolving a request moves stock, so it is the ERP posting
// `resolveMaterialRequest`, not a building block.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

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

  if (itemId) {
    const item = await client
      .from("item")
      .select("id")
      .eq("id", itemId)
      .eq("companyId", args.companyId)
      .maybeSingle();
    if (item.error) return { data: null, error: item.error.message };
    if (!item.data) return { data: null, error: "Item not found" };
  }

  // The resolve issues to this line, so it must be this job's line for the
  // item asked for.
  if (jobMaterialId) {
    const material = await client
      .from("jobMaterial")
      .select("id")
      .eq("id", jobMaterialId)
      .eq("companyId", args.companyId)
      .eq("jobId", operation.data.jobId)
      .eq("itemId", itemId!)
      .maybeSingle();
    if (material.error) return { data: null, error: material.error.message };
    if (!material.data) {
      return { data: null, error: "That material is not on this job" };
    }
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
      quantity: args.quantity ?? null,
      note,
      createdBy: args.userId
    })
    .select("id")
    .single();
  if (inserted.error) return { data: null, error: inserted.error.message };
  return { data: inserted.data, error: null };
}
