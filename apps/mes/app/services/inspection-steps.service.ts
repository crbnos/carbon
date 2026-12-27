// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { stampMethodRevision } from "@carbon/database/method-revision";

/** An inspection step to add to a job operation, as the route rebuilt it. */
export type NewInspectionStep = {
  operationId: string;
  name: string;
  sortOrder?: number;
  nonConformanceActionId: string | null;
};

/**
 * Adds inspection steps to job operations in one transaction that first
 * stamps each affected job once, so an editor holding an older revision of
 * the method gets a conflict instead of overwriting the new steps.
 * The caller checks that every operation and action belongs to the company.
 * @throws when a read or write fails; nothing is written then.
 */
export async function addInspectionSteps(
  db: Kysely<KyselyDatabase>,
  {
    steps,
    companyId,
    userId
  }: { steps: NewInspectionStep[]; companyId: string; userId: string }
) {
  if (steps.length === 0) return;
  const operationIds = [...new Set(steps.map((step) => step.operationId))];

  await withTransaction(db, async (trx) => {
    // One stamp per job: every method of a job shares its root's revision.
    const roots = await trx
      .selectFrom("jobOperation as o")
      .innerJoin("jobMakeMethod as m", (join) =>
        join
          .onRef("m.id", "=", "o.jobMakeMethodId")
          .onRef("m.companyId", "=", "o.companyId")
      )
      .innerJoin("jobMakeMethod as r", (join) =>
        join
          .onRef("r.jobId", "=", "m.jobId")
          .onRef("r.companyId", "=", "m.companyId")
          .on("r.parentMaterialId", "is", null)
      )
      .select("r.id")
      .distinct()
      .where("o.id", "in", operationIds)
      .where("o.companyId", "=", companyId)
      .orderBy("r.id")
      .execute();

    // In id order, so two writers stamping the same jobs never deadlock.
    for (const { id } of roots) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await stampMethodRevision(trx, {
        root: { type: "job", id },
        source: "Sync",
        message: "Added inspection steps",
        summary: { op: "sync", source: "inspection" },
        userId,
        companyId
      });
    }

    await trx
      .insertInto("jobOperationStep")
      .values(
        steps.map((step) => ({
          operationId: step.operationId,
          name: step.name,
          type: "Inspection" as const,
          ...(step.sortOrder !== undefined && { sortOrder: step.sortOrder }),
          nonConformanceActionId: step.nonConformanceActionId,
          companyId,
          createdBy: userId
        }))
      )
      .execute();
  });
}
