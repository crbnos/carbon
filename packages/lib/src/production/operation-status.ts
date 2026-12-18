// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The one writer of a job operation's status from a person (ERP status menu,
// MES Mark as Done, the API), and the step-order check every quantity that can
// finish an operation meets. The shop-floor rules a Start or a Finish meets
// are checked here, under the job's row lock, so no client can skip them.

import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { jobOperationStatus } from "@carbon/database/lifecycle";
import { asStepOrderPolicy } from "@carbon/database/step-order-policy";
import { datetime } from "@carbon/utils/datetime";
import { JOB_PAUSED_REFUSAL } from "./shop-floor";
import {
  type StepOrderStep,
  stepOrderDecision,
  stepOrderRefusal
} from "./step-order";

type Status = Parameters<typeof jobOperationStatus.from>[0];

export type SetOperationStatusResult =
  | { ok: true; id: string; jobId: string; changed: boolean }
  | { ok: false; reason: "notFound" | "refused"; message: string };

/**
 * Why moving an operation to `to` is refused, or null. In Progress is a
 * Start: refused on a Paused job and, under step order Block, before its
 * direct predecessors finish unless time is already on it (a resume). Done
 * under Block always needs the predecessors finished.
 */
export function operationStatusRefusal(args: {
  to: Status;
  jobStatus: string | null;
  stepOrderPolicy: string | null;
  clocked: boolean;
  unfinishedPredecessors: StepOrderStep[];
}): string | null {
  if (args.to !== "In Progress" && args.to !== "Done") return null;
  if (args.to === "In Progress" && args.jobStatus === "Paused") {
    return JOB_PAUSED_REFUSAL;
  }
  const shortfall = stepOrderDecision({
    policy: asStepOrderPolicy(args.stepOrderPolicy),
    clocked: args.to === "In Progress" && args.clocked,
    predecessors: args.unfinishedPredecessors
  });
  return shortfall?.policy === "Block"
    ? stepOrderRefusal(shortfall.steps)
    : null;
}

type Db = Kysely<KyselyDatabase>;

/** The direct predecessors of these operations that are not Done or Canceled, each once. */
function unfinishedPredecessorsOf(
  db: Db,
  companyId: string,
  jobOperationIds: string[]
): Promise<StepOrderStep[]> {
  return db
    .selectFrom("jobOperationDependency as d")
    .innerJoin("jobOperation as p", (join) =>
      join
        .onRef("p.id", "=", "d.dependsOnId")
        .onRef("p.companyId", "=", "d.companyId")
    )
    .select(["p.id", "p.description", "p.order", "p.status"])
    .distinct()
    .where("d.operationId", "in", jobOperationIds)
    .where("d.companyId", "=", companyId)
    .where("p.status", "not in", ["Done", "Canceled"])
    .execute();
}

/**
 * The refusal a Production or Rework quantity on these operations meets: the
 * quantity interceptor sets an operation Done once they reach its target, so
 * under step order Block they wait for every direct predecessor, as Done
 * does. Scrap never finishes an operation and is not checked. Run it in the
 * write's transaction, after the job lock, when the caller has one.
 */
export async function quantityStepOrderRefusal(
  db: Db,
  args: { companyId: string; jobOperationIds: string[] }
): Promise<string | null> {
  const { companyId, jobOperationIds } = args;
  if (jobOperationIds.length === 0) return null;
  const settings = await db
    .selectFrom("companySettings")
    .select("stepOrderPolicy")
    .where("id", "=", companyId)
    .executeTakeFirst();
  if (asStepOrderPolicy(settings?.stepOrderPolicy) !== "Block") return null;
  return operationStatusRefusal({
    to: "Done",
    jobStatus: null,
    stepOrderPolicy: "Block",
    clocked: false,
    unfinishedPredecessors: await unfinishedPredecessorsOf(
      db,
      companyId,
      jobOperationIds
    )
  });
}

/**
 * Set a job operation's status. Takes the job's row lock FOR UPDATE first, as
 * every writer of a job's time and status does: Done ends the operation's
 * timers and, on the last operation, completes the job
 * (`sync_finish_job_operation`), so a write without the job locked first waits
 * in a cycle with a writer holding it. The rules' inputs are read after the
 * lock as new statements, so a predecessor finished by a concurrent writer is
 * seen. Setting the status it already has is a no-op success, so a retried
 * request is safe.
 */
export async function setJobOperationStatus(
  db: Db,
  args: { companyId: string; userId: string; id: string; status: Status }
): Promise<SetOperationStatusResult> {
  const { companyId, id, status } = args;
  return withTransaction(db, async (trx) => {
    // Lock first, read after: a statement that waited on `FOR UPDATE OF`
    // re-reads only the locked row, so the operation would be read stale.
    const job = await trx
      .selectFrom("job")
      .select(["job.id", "job.status"])
      .where(
        "job.id",
        "=",
        trx
          .selectFrom("jobOperation")
          .select("jobOperation.jobId")
          .where("jobOperation.id", "=", id)
          .where("jobOperation.companyId", "=", companyId)
      )
      .where("job.companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    const current =
      job &&
      (await trx
        .selectFrom("jobOperation as op")
        .leftJoin("companySettings as cs", "cs.id", "op.companyId")
        .select(["op.status", "cs.stepOrderPolicy"])
        .where("op.id", "=", id)
        .where("op.companyId", "=", companyId)
        .executeTakeFirst());
    if (!job || !current) {
      return { ok: false, reason: "notFound", message: "Operation not found" };
    }
    if (current.status === status) {
      return { ok: true, id, jobId: job.id, changed: false };
    }
    if (!jobOperationStatus.from(status).includes(current.status)) {
      return {
        ok: false,
        reason: "refused",
        message: jobOperationStatus.refusal(current.status, status)
      };
    }

    const gated =
      (status === "In Progress" || status === "Done") &&
      asStepOrderPolicy(current.stepOrderPolicy) === "Block";
    const [unfinishedPredecessors, clocked] = gated
      ? await Promise.all([
          unfinishedPredecessorsOf(trx, companyId, [id]),
          status === "In Progress"
            ? trx
                .selectFrom("productionEvent")
                .select("id")
                .where("jobOperationId", "=", id)
                .where("companyId", "=", companyId)
                .limit(1)
                .executeTakeFirst()
                .then(Boolean)
            : false
        ])
      : [[], false];

    const refusal = operationStatusRefusal({
      to: status,
      jobStatus: job.status,
      stepOrderPolicy: current.stepOrderPolicy,
      clocked,
      unfinishedPredecessors
    });
    if (refusal) return { ok: false, reason: "refused", message: refusal };

    // The guard holds against a writer that skips the job lock.
    const updated = await trx
      .updateTable("jobOperation")
      .set({
        status,
        updatedBy: args.userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .where("status", "in", jobOperationStatus.from(status))
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) {
      return {
        ok: false,
        reason: "refused",
        message: jobOperationStatus.refusal(null, status)
      };
    }
    return { ok: true, id, jobId: job.id, changed: true };
  });
}
