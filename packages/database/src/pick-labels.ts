// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The read behind a pick label, shared by the MES download routes and the
// print job: one picked picking list line, with its job, its operation and
// who picked it. `hasPickLabel` is the rule alone, for the MES button.

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

type PickingListStatus = Database["public"]["Enums"]["pickingListStatus"];
type PickingListLineStatus =
  Database["public"]["Enums"]["pickingListLineStatus"];

/**
 * One picked picking list line: what was picked, for which job, and where it
 * goes. The fields a pick label prints (`@carbon/documents/labels`).
 */
export type PickLabelData = {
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
  pickerName: string | null;
};

/** Why a picking list line has no pick label. */
export type PickLabelRefusal =
  | "line-not-found"
  | "line-cancelled"
  | "list-cancelled"
  | "nothing-picked"
  | "item-unreadable"
  | "job-unreadable";

/** Each refusal as a sentence, for a download's 404 and the Print Manager. */
export const PICK_LABEL_REFUSALS: Record<PickLabelRefusal, string> = {
  "line-not-found": "The picking list line does not exist.",
  "line-cancelled": "The picking list line is cancelled.",
  "list-cancelled": "The picking list is cancelled.",
  "nothing-picked": "Nothing is picked on the picking list line.",
  "item-unreadable": "The line's item cannot be read.",
  "job-unreadable": "The line's job cannot be read."
};

/**
 * Why a line has no pick label from its own status, its quantity picked and
 * its list's status; null when it has one. A Cancelled line has no bag to
 * label, nor has a line with nothing picked. Cancelling a list leaves its
 * lines' statuses as they were, so the list's status is read too.
 */
export function pickLabelRefusalOf(
  line: { status: PickingListLineStatus; quantityPicked: number },
  listStatus: PickingListStatus | null | undefined
): PickLabelRefusal | null {
  if (line.status === "Cancelled") return "line-cancelled";
  if (listStatus === "Cancelled") return "list-cancelled";
  if (line.quantityPicked <= 0) return "nothing-picked";
  return null;
}

/** Whether a line has a pick label, by `pickLabelRefusalOf`: the MES button shows then. */
export function hasPickLabel(
  line: { status: PickingListLineStatus; quantityPicked: number },
  listStatus: PickingListStatus | null | undefined
): boolean {
  return pickLabelRefusalOf(line, listStatus) === null;
}

/** A pick label's read: the label, why the line has none, or the failed read. */
export type PickLabelRead =
  | { data: PickLabelData; refusal: null; error: null }
  | { data: null; refusal: PickLabelRefusal; error: null }
  | { data: null; refusal: null; error: PostgrestError };

const refused = (refusal: PickLabelRefusal): PickLabelRead => ({
  data: null,
  refusal,
  error: null
});
const failed = (error: PostgrestError): PickLabelRead => ({
  data: null,
  refusal: null,
  error
});

/**
 * One picking list line as a pick label, or why it has none
 * (`pickLabelRefusalOf`). A line whose job or item cannot be read has none
 * either: a label without them names nothing to deliver.
 *
 * The picker is who made the line's newest pick (`readPickerName`), not who
 * last wrote the line: a return of leftover material, an unpick or a cancel
 * also write `updatedBy`. With no pick row to read, it is null and the label
 * prints no picker.
 */
export async function getPickLabel(
  client: SupabaseClient<Database>,
  args: { pickingListLineId: string; companyId: string }
): Promise<PickLabelRead> {
  const lineRead = await client
    .from("pickingListLine")
    .select(
      "id, jobId, pickingListId, jobOperationId, quantityPicked, quantityToPick, status, toStorageUnitId, item(readableId, name, unitOfMeasureCode, itemTrackingType), pickingList(pickingListId, status), jobOperation(order, process:process(name), workCenter:workCenter(name)), toStorageUnit:storageUnit!pickingListLine_toStorageUnitId_fkey(name)"
    )
    .eq("id", args.pickingListLineId)
    .eq("companyId", args.companyId)
    .maybeSingle();

  if (lineRead.error) return failed(lineRead.error);
  const pickingListLine = lineRead.data;
  if (!pickingListLine) return refused("line-not-found");
  const refusal = pickLabelRefusalOf(
    pickingListLine,
    pickingListLine.pickingList?.status
  );
  if (refusal) return refused(refusal);
  const item = pickingListLine.item;
  if (!item?.readableId) return refused("item-unreadable");

  const [jobRead, pickerRead] = await Promise.all([
    // A second read, from the jobs view: one select that embeds the job too
    // is past what the client's type inference can follow.
    client
      .from("jobs")
      .select("jobId, dueDate, itemReadableIdWithRevision, customer(name)")
      .eq("id", pickingListLine.jobId)
      .eq("companyId", args.companyId)
      .maybeSingle(),
    readPickerName(client, {
      pickingListLineId: pickingListLine.id,
      pickingListId: pickingListLine.pickingListId,
      linesideStorageUnitId: pickingListLine.toStorageUnitId,
      itemTrackingType: item.itemTrackingType,
      companyId: args.companyId
    })
  ]);
  if (jobRead.error) return failed(jobRead.error);
  if (pickerRead.error) return failed(pickerRead.error);
  const job = jobRead.data;
  if (!job?.jobId) return refused("job-unreadable");

  return {
    data: {
      pickingListLineId: pickingListLine.id,
      pickingListReadableId: pickingListLine.pickingList?.pickingListId ?? null,
      jobReadableId: job.jobId,
      customerName: job.customer?.name ?? null,
      partReadableId: job.itemReadableIdWithRevision ?? null,
      itemReadableId: item.readableId,
      itemName: item.name,
      quantityPicked: pickingListLine.quantityPicked,
      quantityToPick: pickingListLine.quantityToPick,
      isShort: pickingListLine.status === "Short",
      unitOfMeasureCode: item.unitOfMeasureCode ?? null,
      jobOperationId: pickingListLine.jobOperationId,
      operationOrder: pickingListLine.jobOperation?.order ?? null,
      processName: pickingListLine.jobOperation?.process?.name ?? null,
      destinationName:
        pickingListLine.jobOperation?.workCenter?.name ??
        pickingListLine.toStorageUnit?.name ??
        null,
      dueDate: job.dueDate ?? null,
      pickerName: pickerRead.data
    },
    refusal: null,
    error: null
  };
}

/**
 * The name of who made the line's newest pick, read from a row the pick
 * inserts and nothing later edits. A serial or batch pick writes a Pick
 * `trackedActivity` naming the line (an unpick deletes it). An untracked pick
 * writes an item ledger leg into the line's lineside bin with a positive
 * quantity (an unpick's leg there is negative). The bin is in the filter
 * because a return of leftover material writes a positive leg too, naming the
 * line, into the shelf it returns to. A line whose lineside bin changed after
 * its pick finds no leg. Untracked picks written before the ledger named the
 * line have none either: null, never a guess.
 */
async function readPickerName(
  client: SupabaseClient<Database>,
  pick: {
    pickingListLineId: string;
    pickingListId: string;
    linesideStorageUnitId: string | null;
    itemTrackingType: Database["public"]["Enums"]["itemTrackingType"] | null;
    companyId: string;
  }
): Promise<{ data: string | null; error: PostgrestError | null }> {
  if (pick.itemTrackingType === "Serial" || pick.itemTrackingType === "Batch") {
    const activity = await client
      .from("trackedActivity")
      .select("picker:user!trackedActivity_createdBy_fkey(fullName)")
      .eq("companyId", pick.companyId)
      .eq("type", "Pick")
      .eq("sourceDocument", "Picking List")
      .eq("sourceDocumentId", pick.pickingListId)
      .contains("attributes", { "Picking List Line": pick.pickingListLineId })
      .order("createdAt", { ascending: false })
      .limit(1)
      .maybeSingle();
    return {
      data: activity.data?.picker?.fullName ?? null,
      error: activity.error
    };
  }

  if (!pick.linesideStorageUnitId) return { data: null, error: null };
  const leg = await client
    .from("itemLedger")
    .select("picker:user!itemLedger_createdBy_fkey(fullName)")
    .eq("companyId", pick.companyId)
    .eq("documentType", "Direct Transfer")
    .eq("documentId", pick.pickingListId)
    .eq("documentLineId", pick.pickingListLineId)
    .eq("storageUnitId", pick.linesideStorageUnitId)
    .gt("quantity", 0)
    .order("entryNumber", { ascending: false })
    .limit(1)
    .maybeSingle();
  return { data: leg.data?.picker?.fullName ?? null, error: leg.error };
}
