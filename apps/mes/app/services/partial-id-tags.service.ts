// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Partial ID tags: one row per container of a finished quantity.
// Only the service role writes one: the MES save inserts it after its checks,
// and the void updates it. No API caller saves, updates or deletes a tag.

import { type Database, fetchAllRecords } from "@carbon/database";
import { partialIdTagStatus } from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import {
  NotFoundError,
  RuleError,
  refusal,
  type ServiceError
} from "@carbon/errors";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_UNTAGGED_LOGS } from "#/utils/partialIdTags";

/**
 * The tags one save made, in container order: those carrying its `saveKey`.
 * Empty when that save never committed.
 */
export async function getPartialIdTagsBySaveKey(
  serviceRole: SupabaseClient<Database>,
  args: { companyId: string; saveKey: string }
) {
  return serviceRole
    .from("partialIdTag")
    .select(
      "id, partialIdTagId, containerNumber, jobOperationId, productionQuantityId, createdBy"
    )
    .eq("companyId", args.companyId)
    .eq("saveKey", args.saveKey)
    .order("containerNumber");
}

/** The log a save tags: one productionQuantity row of the company, or null. */
export async function getTaggedLog(
  client: SupabaseClient<Database>,
  args: { companyId: string; productionQuantityId: string }
) {
  return client
    .from("productionQuantity")
    .select("id, type, jobOperationId, quantity, createdBy")
    .eq("id", args.productionQuantityId)
    .eq("companyId", args.companyId)
    .maybeSingle();
}

/** Whether any tag, Active or Void, names the log. */
export async function getLogTagCount(
  serviceRole: SupabaseClient<Database>,
  args: { companyId: string; productionQuantityId: string }
) {
  return serviceRole
    .from("partialIdTag")
    .select("id", { count: "exact", head: true })
    .eq("companyId", args.companyId)
    .eq("productionQuantityId", args.productionQuantityId);
}

/**
 * The operator's own logs on an operation that no tag names, Active or Void,
 * newest first, at most `MAX_UNTAGGED_LOGS`: the Production quantities the tag
 * list offers to tag later (a log made with the switch off, from the Batch
 * Complete grid, or whose tag save was lost). One query: the embedded tags
 * left-join, and `is null` keeps the logs with none. Each carries the
 * operation's part unit, which the tags take.
 */
export async function getUntaggedLogs(
  client: SupabaseClient<Database>,
  args: { companyId: string; jobOperationId: string; userId: string }
) {
  const logs = await client
    .from("productionQuantity")
    .select(
      "id, quantity, createdAt, partialIdTag(id), jobOperation(jobMakeMethod(item(unitOfMeasureCode)))"
    )
    .eq("companyId", args.companyId)
    .eq("jobOperationId", args.jobOperationId)
    .eq("createdBy", args.userId)
    .eq("type", "Production")
    .is("partialIdTag", null)
    .order("createdAt", { ascending: false })
    .order("id")
    .limit(MAX_UNTAGGED_LOGS);
  if (logs.error) return { data: null, error: logs.error };
  return {
    data: logs.data.map(({ id, quantity, createdAt, jobOperation }) => ({
      id,
      quantity,
      createdAt,
      unitOfMeasureCode:
        jobOperation?.jobMakeMethod?.item?.unitOfMeasureCode ?? null
    })),
    error: null
  };
}

/** The operation a tag was saved on, for the void's ability check. */
export async function getPartialIdTagOperation(
  serviceRole: SupabaseClient<Database>,
  args: { id: string; companyId: string }
) {
  return serviceRole
    .from("partialIdTag")
    .select("jobOperationId")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .maybeSingle();
}

/**
 * One statement, as the service role: no API caller writes a tag. Pass only
 * rows `savePartialIdTags` built from the operation it checked.
 */
export async function insertPartialIdTags(
  serviceRole: SupabaseClient<Database>,
  rows: Database["public"]["Tables"]["partialIdTag"]["Insert"][]
) {
  return serviceRole
    .from("partialIdTag")
    .insert(rows)
    .select("id, partialIdTagId, containerNumber");
}

/**
 * Voids an Active tag as the service role; no API caller may update a tag.
 * Refuses an id that is no tag of the company (not found) and a tag that is
 * no longer Active (a rule); a database failure is an internal refusal, its
 * cause kept for the log.
 */
export async function voidPartialIdTag(
  serviceRole: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string; at: string }
): Promise<Result<{ id: string }, ServiceError>> {
  const voided = await serviceRole
    .from("partialIdTag")
    .update({
      status: "Void",
      voidedBy: args.userId,
      voidedAt: args.at,
      updatedBy: args.userId,
      updatedAt: args.at
    })
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    // Only an Active tag: a Void one keeps who voided it and when.
    .in("status", partialIdTagStatus.from("Void", ["Active"]))
    .select("id")
    .maybeSingle();
  if (voided.error) return Result.err(refusal(voided.error));
  if (voided.data) return Result.ok(voided.data);

  // Nothing changed: say why.
  const current = await serviceRole
    .from("partialIdTag")
    .select("status")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (current.error) return Result.err(refusal(current.error));
  if (!current.data) {
    return Result.err(
      new NotFoundError({ message: "Partial ID tag not found" })
    );
  }
  return Result.err(
    new RuleError({
      message: partialIdTagStatus.refusal(current.data.status, "Void")
    })
  );
}

/**
 * The job's tags, newest first, each with who printed it and how, for the MES
 * list. Every page: a job past the row cap keeps its oldest tags. The id
 * breaks ties, so no tag falls between two pages.
 */
export async function getJobPartialIdTags(
  client: SupabaseClient<Database>,
  args: { jobId: string; companyId: string }
) {
  return fetchAllRecords(() =>
    client
      .from("partialIdTag")
      .select(
        "id, partialIdTagId, quantity, unitOfMeasureCode, containerNumber, containerCount, remarks, status, createdBy, createdAt, voidedBy, voidedAt, jobOperation(description), partialIdTagPrint(id, output, printerName, createdBy, createdAt)"
      )
      .eq("jobId", args.jobId)
      .eq("companyId", args.companyId)
      .order("createdAt", { ascending: false })
      .order("containerNumber")
      .order("id")
      .order("createdAt", {
        referencedTable: "partialIdTagPrint",
        ascending: false
      })
  );
}

/** The job a tag belongs to, for the QR target. */
export async function getPartialIdTagJobId(
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string }
) {
  return client
    .from("partialIdTag")
    .select("jobId")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .maybeSingle();
}
