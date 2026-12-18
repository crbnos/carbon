// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Database, getLocationTimeZone } from "@carbon/database";
import { formatDocumentQuantity } from "@carbon/documents/utils";
import {
  formatPartialIdTagStamp,
  type PartialIdTagLabelItem
} from "@carbon/documents/zpl";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCompanyFormats } from "./document-edit.server";

const logger = getLogger("lib", "partial-id-tag-label");

export type LoadedPartialIdTagLabel = PartialIdTagLabelItem & {
  status: Database["public"]["Enums"]["partialIdTagStatus"];
};

/**
 * The labels of the given tags, read for the print task and the MES download
 * routes alike. Job fields are read now, so a reprint shows the job as it is.
 * Throws when a read fails; answers [] for ids of no tag of the company.
 */
export async function loadPartialIdTagLabels(
  client: SupabaseClient<Database>,
  args: { companyId: string; ids: string[] }
): Promise<LoadedPartialIdTagLabel[]> {
  const { companyId } = args;
  // The customer's foreign key is named: unnamed, the select's type does not
  // resolve ("DeduplicateRelationships ... infinitely circular").
  const { data: tags, error } = await client
    .from("partialIdTag")
    .select(
      "id, partialIdTagId, quantity, unitOfMeasureCode, containerNumber, containerCount, remarks, status, createdAt, job(jobId, quantity, unitOfMeasureCode, locationId, customer!job_customerId_fkey(name)), item(readableIdWithRevision, name), trackedEntity(readableId), createdByUser:user!partialIdTag_createdBy_fkey(fullName)"
    )
    .in("id", args.ids)
    .eq("companyId", companyId)
    // A save's tags print in container order, the saves oldest first.
    .order("createdAt")
    .order("containerNumber");
  if (error) {
    logger.error("Failed to read the partial ID tags", { companyId, error });
    throw new Error(
      `Failed to read the partial ID tags of company ${companyId}`
    );
  }
  if (tags.length === 0) return [];

  // The stamp is the job location's local time: one read per location.
  const locationIds = [...new Set(tags.map((tag) => tag.job.locationId))];
  const [timeZones, formats] = await Promise.all([
    Promise.all(
      locationIds.map(
        async (locationId) =>
          [
            locationId,
            await getLocationTimeZone(client, locationId, companyId)
          ] as const
      )
    ).then((entries) => new Map(entries)),
    getCompanyFormats(client, companyId)
  ]);

  return tags.map((tag) => {
    const { job, item, trackedEntity, createdByUser } = tag;
    const jobQuantity = formatDocumentQuantity(job.quantity, formats);
    return {
      id: tag.id,
      partialIdTagId: tag.partialIdTagId ?? "",
      customerName: job.customer?.name ?? null,
      itemReadableId: item?.readableIdWithRevision ?? "",
      itemDescription: item?.name ?? null,
      jobReadableId: job.jobId,
      jobQuantity: job.unitOfMeasureCode
        ? `${jobQuantity} ${job.unitOfMeasureCode}`
        : jobQuantity,
      quantity: formatDocumentQuantity(tag.quantity, formats),
      unitOfMeasureCode: tag.unitOfMeasureCode,
      batchNumber: trackedEntity?.readableId ?? null,
      containerNumber: tag.containerNumber,
      containerCount: tag.containerCount,
      remarks: tag.remarks ?? null,
      createdAtText: formatPartialIdTagStamp(
        tag.createdAt,
        timeZones.get(job.locationId)!,
        formats
      ),
      createdByName: createdByUser?.fullName ?? "",
      status: tag.status
    };
  });
}
