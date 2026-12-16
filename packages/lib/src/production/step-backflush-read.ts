// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { classify } from "@carbon/database/database-error";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { planStepBackflush, type StepBackflushIssue } from "./step-backflush";

/** One issue a step record calls for, ready for the `issue` posting. */
export type StepRecordIssue = StepBackflushIssue & {
  operationId: string;
  /**
   * The material's issued quantity this plan was read against, plus this
   * issue: the posting issues only what still reaches it, under the
   * material's lock.
   */
  maxQuantityIssued: number;
};

// The step-link `quantity` column can be missing while an app runs ahead of
// its migration: PostgREST then fails the whole select, so the read falls
// back to the bare links.
function isMissingQuantityColumn(error: PostgrestError | null) {
  const failure = classify(error);
  return failure?.kind === "schemaMismatch" && failure.column === "quantity";
}

/**
 * What recording a job operation step issues: the untracked materials the
 * step owns, one unit's worth for each unit that recorded an owning step, less
 * what is already issued (`planStepBackflush`). Eligibility mirrors
 * backflush_job_materials: Material, Part or Consumable, not Make to Order,
 * neither serial nor batch tracked. The caller posts each issue; a failed
 * issue leaves the part manually issuable.
 *
 * The MES calls it after an operator records a step, and the inspection
 * result service's callers after results decide one.
 */
export async function readStepRecordIssues(
  client: SupabaseClient<Database>,
  args: { jobOperationStepId: string; companyId: string }
): Promise<{ data: StepRecordIssue[]; error: PostgrestError | null }> {
  const none = (error: PostgrestError | null = null) => ({
    data: [],
    error
  });
  const step = await client
    .from("jobOperationStep")
    .select("id, operationId")
    .eq("id", args.jobOperationStepId)
    .eq("companyId", args.companyId)
    .single();
  if (step.error || !step.data.operationId) return none(step.error);
  const operationId = step.data.operationId;

  const [steps, operation] = await Promise.all([
    client
      .from("jobOperationStep")
      .select("id")
      .eq("operationId", operationId)
      .order("sortOrder", { ascending: true })
      .order("id", { ascending: true }),
    client
      .from("jobOperation")
      .select("id, jobMakeMethodId")
      .eq("id", operationId)
      .single()
  ]);
  if (steps.error || !steps.data?.[0]) return none(steps.error);
  if (operation.error || !operation.data?.jobMakeMethodId) {
    return none(operation.error);
  }
  const stepIds = steps.data.map((s) => s.id);

  const materials = await client
    .from("jobMaterial")
    .select("id, itemId, quantity, quantityIssued, methodType, jobOperationId")
    .eq("jobMakeMethodId", operation.data.jobMakeMethodId)
    .eq("companyId", args.companyId)
    .in("itemType", ["Material", "Part", "Consumable"])
    .neq("methodType", "Make to Order")
    .eq("requiresSerialTracking", false)
    .eq("requiresBatchTracking", false);
  if (materials.error || !materials.data?.length) {
    return none(materials.error);
  }
  const materialIds = materials.data.map((m) => m.id);

  let stepLinks = await client
    .from("jobMaterialStep")
    .select("jobMaterialId, jobOperationStepId, quantity")
    .in("jobMaterialId", materialIds);
  if (isMissingQuantityColumn(stepLinks.error)) {
    stepLinks = (await client
      .from("jobMaterialStep")
      .select("jobMaterialId, jobOperationStepId")
      .in("jobMaterialId", materialIds)) as unknown as typeof stepLinks;
  }
  if (stepLinks.error) return none(stepLinks.error);

  const records = await client
    .from("jobOperationStepRecord")
    .select("jobOperationStepId, index")
    .in("jobOperationStepId", stepIds);
  if (records.error) return none(records.error);

  const issued = new Map(
    materials.data.map((m) => [m.id, m.quantityIssued ?? 0])
  );
  const issues = planStepBackflush({
    operationId,
    stepIds,
    materials: materials.data,
    stepLinks: (stepLinks.data ?? []).map((link) => ({
      jobMaterialId: link.jobMaterialId,
      jobOperationStepId: link.jobOperationStepId,
      quantity: link.quantity ?? null
    })),
    records: records.data ?? []
  });
  return {
    data: issues.map((issue) => ({
      ...issue,
      operationId,
      maxQuantityIssued: (issued.get(issue.materialId) ?? 0) + issue.quantity
    })),
    error: null
  };
}
