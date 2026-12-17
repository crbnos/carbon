// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The read behind a pick label, shared by the MES download routes and the
// print job: one picked picking list line, with its job, its operation and
// who picked it.

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

/**
 * The fields a pick label prints. Same shape as `PickLabelItem`
 * (`@carbon/documents/zpl`), which this package cannot import.
 */
export type PickLabel = {
  pickingListLineId: string;
  pickingListReadableId: string | null;
  jobReadableId: string;
  customerName: string | null;
  partReadableId: string | null;
  itemReadableId: string;
  itemName: string;
  quantityPicked: number;
  quantityToPick: number;
  isShort: boolean;
  unitOfMeasureCode: string | null;
  jobOperationId: string | null;
  operationOrder: number | null;
  processName: string | null;
  destinationName: string | null;
  dueDate: string | null;
  pickedByName: string | null;
};

/**
 * One picking list line as a pick label. `data` is null when the line does
 * not exist in the company or nothing is picked on it yet: there is no bag
 * to label. A Cancelled line has no label either.
 *
 * "Picked by" is `updatedBy`: the MES pick writes it with the effective user
 * (the Console Mode operator), and the line has no `pickedBy` column.
 */
export async function getPickLabel(
  client: SupabaseClient<Database>,
  args: { pickingListLineId: string; companyId: string }
): Promise<{ data: PickLabel | null; error: PostgrestError | null }> {
  const result = await client
    .from("pickingListLine")
    .select(
      "id, jobId, jobOperationId, quantityPicked, quantityToPick, status, item(readableId, name, unitOfMeasureCode), pickingList(pickingListId), jobOperation(order, process:process(name), workCenter:workCenter(name)), toStorageUnit:storageUnit!pickingListLine_toStorageUnitId_fkey(name), pickedBy:user!pickingListLine_updatedBy_fkey(fullName)"
    )
    .eq("id", args.pickingListLineId)
    .eq("companyId", args.companyId)
    .maybeSingle();

  if (result.error) return { data: null, error: result.error };
  const line = result.data;
  if (
    !line ||
    line.status === "Cancelled" ||
    Number(line.quantityPicked ?? 0) <= 0
  ) {
    return { data: null, error: null };
  }

  // A second read, from the jobs view: one select that embeds the job too
  // is past what the client's type inference can follow.
  const job = await client
    .from("jobs")
    .select("jobId, dueDate, itemReadableIdWithRevision, customer(name)")
    .eq("id", line.jobId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (job.error) return { data: null, error: job.error };

  return {
    data: {
      pickingListLineId: line.id,
      pickingListReadableId: line.pickingList?.pickingListId ?? null,
      jobReadableId: job.data?.jobId ?? "",
      customerName: job.data?.customer?.name ?? null,
      partReadableId: job.data?.itemReadableIdWithRevision ?? null,
      itemReadableId: line.item?.readableId ?? "",
      itemName: line.item?.name ?? "",
      quantityPicked: Number(line.quantityPicked ?? 0),
      quantityToPick: Number(line.quantityToPick ?? 0),
      isShort: line.status === "Short",
      unitOfMeasureCode: line.item?.unitOfMeasureCode ?? null,
      jobOperationId: line.jobOperationId,
      operationOrder: line.jobOperation?.order ?? null,
      processName: line.jobOperation?.process?.name ?? null,
      destinationName:
        line.jobOperation?.workCenter?.name ?? line.toStorageUnit?.name ?? null,
      dueDate: job.data?.dueDate ?? null,
      pickedByName: line.pickedBy?.fullName ?? null
    },
    error: null
  };
}
