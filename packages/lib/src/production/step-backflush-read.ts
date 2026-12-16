// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import {
  planStepBackflush,
  type StepBackflushIssue,
  type StepBackflushLink,
  type StepBackflushMaterial
} from "./step-backflush";

/** One issue a step record calls for, ready for the `issue` posting. */
export type StepRecordIssue = StepBackflushIssue & {
  operationId: string;
  /**
   * The material's issued quantity this plan was read against, plus this
   * issue: the posting issues only what still reaches it, under the
   * material's lock, so a stale plan (a retry, a concurrent record) never
   * issues twice.
   */
  maxQuantityIssued: number;
};

const backflushedItemTypes = ["Material", "Part", "Consumable"] as const;

const toNumber = (value: string | number | null) =>
  value === null ? null : Number(value);

/**
 * What recording a job operation step issues: the untracked materials the
 * step owns, one unit's worth for each unit that recorded an owning step, less
 * what is already issued (`planStepBackflush`). Eligibility mirrors
 * backflush_job_materials: Material, Part or Consumable, not Make to Order,
 * neither serial nor batch tracked.
 *
 * Two round trips: the operation's steps, then its materials with their step
 * links and its step records at once. The `step-record-backflush` job posts
 * each issue.
 */
export async function readStepRecordIssues(
  db: Kysely<KyselyDatabase>,
  {
    jobOperationStepId,
    companyId
  }: { jobOperationStepId: string; companyId: string }
): Promise<StepRecordIssue[]> {
  // Every step of the recorded step's operation, in order: the first owns the
  // loose parts.
  const steps = await db
    .selectFrom("jobOperationStep as s")
    .innerJoin("jobOperation as o", (join) =>
      join
        .onRef("o.id", "=", "s.operationId")
        .onRef("o.companyId", "=", "s.companyId")
    )
    .select(["s.id", "s.operationId", "o.jobMakeMethodId"])
    .where("s.companyId", "=", companyId)
    .where((eb) =>
      eb(
        "s.operationId",
        "=",
        eb
          .selectFrom("jobOperationStep as r")
          .select("r.operationId")
          .where("r.id", "=", jobOperationStepId)
          .where("r.companyId", "=", companyId)
      )
    )
    .orderBy("s.sortOrder")
    .orderBy("s.id")
    .execute();
  const first = steps[0];
  if (!first?.operationId || !first.jobMakeMethodId) return [];
  const { operationId, jobMakeMethodId } = first;
  const stepIds = steps.map((s) => s.id);

  const [materialRows, records] = await Promise.all([
    db
      .selectFrom("jobMaterial as m")
      .leftJoin("jobMaterialStep as l", "l.jobMaterialId", "m.id")
      .select([
        "m.id",
        "m.itemId",
        "m.quantity",
        "m.quantityIssued",
        "m.jobOperationId",
        "l.jobOperationStepId as linkStepId",
        "l.quantity as linkQuantity"
      ])
      .where("m.companyId", "=", companyId)
      .where("m.jobMakeMethodId", "=", jobMakeMethodId)
      .where("m.itemType", "in", backflushedItemTypes)
      .where("m.methodType", "!=", "Make to Order")
      .where("m.requiresSerialTracking", "=", false)
      .where("m.requiresBatchTracking", "=", false)
      .execute(),
    db
      .selectFrom("jobOperationStepRecord")
      .select(["jobOperationStepId", "index"])
      .where("companyId", "=", companyId)
      .where("jobOperationStepId", "in", stepIds)
      .execute()
  ]);

  // One row per material and step link: fold them back apart.
  const materials = new Map<string, StepBackflushMaterial>();
  const stepLinks: StepBackflushLink[] = [];
  for (const row of materialRows) {
    if (!materials.has(row.id)) {
      materials.set(row.id, {
        id: row.id,
        itemId: row.itemId,
        quantity: toNumber(row.quantity),
        quantityIssued: toNumber(row.quantityIssued),
        jobOperationId: row.jobOperationId
      });
    }
    if (row.linkStepId) {
      stepLinks.push({
        jobMaterialId: row.id,
        jobOperationStepId: row.linkStepId,
        quantity: toNumber(row.linkQuantity)
      });
    }
  }

  return planStepBackflush({
    operationId,
    stepIds,
    materials: [...materials.values()],
    stepLinks,
    records
  }).map((issue) => ({
    ...issue,
    operationId,
    maxQuantityIssued:
      (materials.get(issue.materialId)?.quantityIssued ?? 0) + issue.quantity
  }));
}
