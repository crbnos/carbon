// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Database,
  fetchAllByIds,
  getCompanyTimeZone
} from "@carbon/database";
import {
  formatPartialIdTagStamp,
  type PartialIdTagLabelItem
} from "@carbon/documents/labels";
import {
  type DocumentFormats,
  formatDocumentQuantity
} from "@carbon/documents/utils";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCompanyFormats } from "./document-edit.server";

type LoadedPartialIdTagLabel = PartialIdTagLabelItem & {
  status: Database["public"]["Enums"]["partialIdTagStatus"];
};

/** One tag as `loadPartialIdTagLabels` reads it, with its job, part, lot and maker. */
export type PartialIdTagRow = {
  id: string;
  partialIdTagId: string | null;
  quantity: number;
  unitOfMeasureCode: string | null;
  containerNumber: number;
  containerCount: number;
  remarks: string | null;
  status: Database["public"]["Enums"]["partialIdTagStatus"];
  createdAt: string;
  job: {
    jobId: string;
    quantity: number;
    unitOfMeasureCode: string | null;
    location: { timezone: string | null } | null;
    customer: { name: string } | null;
  };
  item: {
    readableIdWithRevision: string | null;
    name: string;
    unitOfMeasureCode: string | null;
  } | null;
  trackedEntity: { readableId: string | null } | null;
  createdByUser: { fullName: string | null } | null;
};

type PartialIdTagPrintOrder = {
  id: string;
  createdAt: string;
  saveKey: string | null;
  containerNumber: number;
};

/**
 * The labels of the given tags, read for the print task and the MES download
 * routes alike. Job fields are read now, so a reprint shows the job as it is.
 * Answers [] for ids of no tag of the company.
 *
 * @throws When the tags, the company's formats or its time zone cannot be read.
 */
export async function loadPartialIdTagLabels(
  client: SupabaseClient<Database>,
  args: { companyId: string; ids: string[] }
): Promise<LoadedPartialIdTagLabel[]> {
  const { companyId } = args;
  // The location's and the customer's foreign keys are named: unnamed, the
  // select's type does not resolve ("DeduplicateRelationships ... infinitely
  // circular").
  const selectTags = (ids: string[]) =>
    client
      .from("partialIdTag")
      .select(
        "id, partialIdTagId, saveKey, quantity, unitOfMeasureCode, containerNumber, containerCount, remarks, status, createdAt, job(jobId, quantity, unitOfMeasureCode, location!job_locationId_fkey(timezone), customer!job_customerId_fkey(name)), item(readableIdWithRevision, name, unitOfMeasureCode), trackedEntity(readableId), createdByUser:user!partialIdTag_createdBy_fkey(fullName)"
      )
      .in("id", ids)
      .eq("companyId", companyId)
      .order("createdAt")
      .order("saveKey")
      .order("containerNumber")
      .order("id");
  type TagRow = NonNullable<
    Awaited<ReturnType<typeof selectTags>>["data"]
  >[number];
  // A download asks for up to 200 tags: in groups, so each `.in()` fits in
  // the request URL.
  const read = await fetchAllByIds<TagRow>(args.ids, selectTags);
  if (read.error) {
    throw new Error(
      `Failed to read the partial ID tags of company ${companyId}`,
      { cause: read.error }
    );
  }
  const tags = read.data.sort(comparePartialIdTagsForPrint);
  if (tags.length === 0) return [];

  // The stamp is the job location's local time, embedded in the read; a
  // location with no time zone of its own takes the company's, read only then.
  const [companyTimeZone, formats] = await Promise.all([
    tags.some((tag) => !tag.job.location?.timezone)
      ? getCompanyTimeZone(client, companyId)
      : null,
    getCompanyFormats(client, companyId)
  ]);

  return tags.map((tag) =>
    toPartialIdTagLabel(tag, { formats, companyTimeZone })
  );
}

/**
 * One tag's label from its row. A tag saved when its part had no unit prints
 * the part's unit now; with neither, the bare quantity.
 *
 * @param context.companyTimeZone - The stamp's zone when the job's location
 * has none; the loader reads it only then.
 */
export function toPartialIdTagLabel(
  tag: PartialIdTagRow,
  context: { formats: DocumentFormats; companyTimeZone: string | null }
): LoadedPartialIdTagLabel {
  const { formats, companyTimeZone } = context;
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
    unitOfMeasureCode: tag.unitOfMeasureCode ?? item?.unitOfMeasureCode ?? null,
    batchNumber: trackedEntity?.readableId ?? null,
    containerNumber: tag.containerNumber,
    containerCount: tag.containerCount,
    remarks: tag.remarks ?? null,
    createdAtText: formatPartialIdTagStamp(
      tag.createdAt,
      // Set whenever a tag's location has no time zone of its own.
      job.location?.timezone || companyTimeZone!,
      formats
    ),
    createdByName: createdByUser?.fullName ?? "",
    status: tag.status
  };
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The order tags print in, across the groups a download reads them in: the
 * saves oldest first, each save's tags together in container order. Two saves
 * can share a createdAt, so the save key comes before the container number.
 * PostgREST answers every timestamp in UTC in one format, so the strings sort
 * as the instants do.
 */
export function comparePartialIdTagsForPrint(
  a: PartialIdTagPrintOrder,
  b: PartialIdTagPrintOrder
): number {
  return (
    compareText(a.createdAt, b.createdAt) ||
    compareText(a.saveKey ?? "", b.saveKey ?? "") ||
    a.containerNumber - b.containerNumber ||
    compareText(a.id, b.id)
  );
}
