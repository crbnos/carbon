// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The read behind a pick label, shared by the MES download routes and the
// print job: one picked picking list line, with its job, its operation and
// who picked it.

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

/**
 * One picked picking list line: what was picked, for which job, and where it
 * goes. The fields a pick label prints (`@carbon/documents/zpl`).
 */
export type PickLabel = {
  pickingListLineId: string;
  pickingListReadableId: string | null;
  jobReadableId: string;
  customerName: string | null;
  /** The job's part, with its revision. */
  partReadableId: string | null;
  itemReadableId: string;
  itemName: string;
  quantityPicked: number;
  quantityToPick: number;
  /** The line is Short: it prints `SHORT: picked of to pick`. */
  isShort: boolean;
  unitOfMeasureCode: string | null;
  jobOperationId: string | null;
  operationOrder: number | null;
  processName: string | null;
  /** The operation's work center, else the lineside storage unit. */
  destinationName: string | null;
  /** The job's due date as stored (YYYY-MM-DD). */
  dueDate: string | null;
  pickedByName: string | null;
};

/**
 * One picking list line as a pick label. `data` is null when the line does
 * not exist in the company or nothing is picked on it yet: there is no bag
 * to label. A Cancelled line has no label either, nor a line on a Cancelled
 * list: cancelling a list leaves its lines' statuses as they were. Nor does a
 * line whose job or item cannot be read: a label without them names nothing
 * to deliver.
 *
 * "Picked by" is who made the line's newest pick (`readPickedBy`), not who
 * last wrote the line: a return of leftover material, an unpick or a cancel
 * also write `updatedBy`. With no pick row to read, it is null and the label
 * prints no picker.
 */
export async function getPickLabel(
  client: SupabaseClient<Database>,
  args: { pickingListLineId: string; companyId: string }
): Promise<{ data: PickLabel | null; error: PostgrestError | null }> {
  const result = await client
    .from("pickingListLine")
    .select(
      "id, jobId, pickingListId, jobOperationId, quantityPicked, quantityToPick, status, toStorageUnitId, item(readableId, name, unitOfMeasureCode, itemTrackingType), pickingList(pickingListId, status), jobOperation(order, process:process(name), workCenter:workCenter(name)), toStorageUnit:storageUnit!pickingListLine_toStorageUnitId_fkey(name)"
    )
    .eq("id", args.pickingListLineId)
    .eq("companyId", args.companyId)
    .maybeSingle();

  if (result.error) return { data: null, error: result.error };
  const line = result.data;
  if (
    !line ||
    line.status === "Cancelled" ||
    line.pickingList?.status === "Cancelled" ||
    line.quantityPicked <= 0 ||
    !line.item?.readableId
  ) {
    return { data: null, error: null };
  }

  const [job, pickedBy] = await Promise.all([
    // A second read, from the jobs view: one select that embeds the job too
    // is past what the client's type inference can follow.
    client
      .from("jobs")
      .select("jobId, dueDate, itemReadableIdWithRevision, customer(name)")
      .eq("id", line.jobId)
      .eq("companyId", args.companyId)
      .maybeSingle(),
    readPickedBy(client, {
      ...line,
      tracked:
        line.item?.itemTrackingType === "Serial" ||
        line.item?.itemTrackingType === "Batch",
      companyId: args.companyId
    })
  ]);
  if (job.error) return { data: null, error: job.error };
  if (pickedBy.error) return { data: null, error: pickedBy.error };
  if (!job.data?.jobId) return { data: null, error: null };

  return {
    data: {
      pickingListLineId: line.id,
      pickingListReadableId: line.pickingList?.pickingListId ?? null,
      jobReadableId: job.data.jobId,
      customerName: job.data.customer?.name ?? null,
      partReadableId: job.data.itemReadableIdWithRevision ?? null,
      itemReadableId: line.item.readableId,
      itemName: line.item.name,
      quantityPicked: line.quantityPicked,
      quantityToPick: line.quantityToPick,
      isShort: line.status === "Short",
      unitOfMeasureCode: line.item?.unitOfMeasureCode ?? null,
      jobOperationId: line.jobOperationId,
      operationOrder: line.jobOperation?.order ?? null,
      processName: line.jobOperation?.process?.name ?? null,
      destinationName:
        line.jobOperation?.workCenter?.name ?? line.toStorageUnit?.name ?? null,
      dueDate: job.data.dueDate ?? null,
      pickedByName: pickedBy.data
    },
    error: null
  };
}

/**
 * The name of who made the line's newest pick, read from a row the pick
 * inserts and nothing later edits. A serial or batch pick writes a Pick
 * `trackedActivity` naming the line (an unpick deletes it). An untracked pick
 * writes an item ledger leg into the line's lineside bin with a positive
 * quantity (an unpick's leg there is negative, and a return names no line).
 * Untracked picks written before the ledger named the line have no such row:
 * null, never a guess.
 */
async function readPickedBy(
  client: SupabaseClient<Database>,
  line: {
    id: string;
    pickingListId: string;
    toStorageUnitId: string | null;
    tracked: boolean;
    companyId: string;
  }
): Promise<{ data: string | null; error: PostgrestError | null }> {
  if (line.tracked) {
    const activity = await client
      .from("trackedActivity")
      .select("picker:user!trackedActivity_createdBy_fkey(fullName)")
      .eq("companyId", line.companyId)
      .eq("type", "Pick")
      .eq("sourceDocument", "Picking List")
      .eq("sourceDocumentId", line.pickingListId)
      .contains("attributes", { "Picking List Line": line.id })
      .order("createdAt", { ascending: false })
      .limit(1)
      .maybeSingle();
    return {
      data: activity.data?.picker?.fullName ?? null,
      error: activity.error
    };
  }

  if (!line.toStorageUnitId) return { data: null, error: null };
  const leg = await client
    .from("itemLedger")
    .select("picker:user!itemLedger_createdBy_fkey(fullName)")
    .eq("companyId", line.companyId)
    .eq("documentType", "Direct Transfer")
    .eq("documentId", line.pickingListId)
    .eq("documentLineId", line.id)
    .eq("storageUnitId", line.toStorageUnitId)
    .gt("quantity", 0)
    .order("entryNumber", { ascending: false })
    .limit(1)
    .maybeSingle();
  return { data: leg.data?.picker?.fullName ?? null, error: leg.error };
}
