// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Partial ID tags (ENG-424): one row per container of a finished quantity.
// The operator's client saves them, so RLS checks each row; only the service
// role voids one, because no API caller may update a tag.

import type { Database } from "@carbon/database";
import { partialIdTagStatus } from "@carbon/database/lifecycle";
import type { SupabaseClient } from "@supabase/supabase-js";

/** One statement, as the operator: RLS checks the author, the status and the references. */
export async function insertPartialIdTags(
  client: SupabaseClient<Database>,
  rows: Database["public"]["Tables"]["partialIdTag"]["Insert"][]
) {
  return client
    .from("partialIdTag")
    .insert(rows)
    .select("id, partialIdTagId, containerNumber");
}

/** Voids an Active tag as the service role; no API caller may update a tag. */
export async function voidPartialIdTag(
  serviceRole: SupabaseClient<Database>,
  args: { id: string; companyId: string; userId: string; at: string }
): Promise<
  | { data: { id: string }; error: null }
  | { data: null; error: string; status: 404 | 422 | 500 }
> {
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
  if (voided.error) {
    return { data: null, error: voided.error.message, status: 500 };
  }
  if (voided.data) return { data: voided.data, error: null };

  // Nothing changed: say why.
  const current = await serviceRole
    .from("partialIdTag")
    .select("status")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (current.error) {
    return { data: null, error: current.error.message, status: 500 };
  }
  if (!current.data) {
    return { data: null, error: "Partial ID tag not found", status: 404 };
  }
  return {
    data: null,
    error: partialIdTagStatus.refusal(current.data.status, "Void"),
    status: 422
  };
}

/** The job's tags, newest first, each with who printed it and how, for the MES list. */
export async function getJobPartialIdTags(
  client: SupabaseClient<Database>,
  args: { jobId: string; companyId: string }
) {
  return client
    .from("partialIdTag")
    .select(
      "id, partialIdTagId, quantity, unitOfMeasureCode, containerNumber, containerCount, remarks, status, createdBy, createdAt, voidedBy, voidedAt, jobOperation(description), partialIdTagPrint(id, output, printerName, createdBy, createdAt)"
    )
    .eq("jobId", args.jobId)
    .eq("companyId", args.companyId)
    .order("createdAt", { ascending: false })
    .order("containerNumber")
    .order("createdAt", {
      referencedTable: "partialIdTagPrint",
      ascending: false
    });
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
