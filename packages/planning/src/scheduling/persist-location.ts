// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DB } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { type Kysely, sql, type Transaction } from "kysely";
import { lastSavedScheduleRunStartedAt, newestRunSaves } from "../run-order.ts";
import { msToInstantIso } from "./date-utils.ts";
import {
  type JobWrites,
  PLACEMENT_CASTS,
  type PlacementColumn,
  type PlacementWrite
} from "./run-overlay.ts";

const PLACEMENT_COLUMNS = Object.keys(PLACEMENT_CASTS) as PlacementColumn[];

// Postgres takes at most 65,535 parameters per statement.
const CHUNK = 1000;

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    out.push(rows.slice(i, i + CHUNK));
  }
  return out;
}

/**
 * Write the placements of operations that all set the same columns, in one
 * statement. Every UPDATE is queued for the audit/search handlers, so a row
 * whose placement is unchanged is not written at all.
 */
async function updatePlacements(
  trx: Transaction<DB>,
  rows: { id: string; placement: PlacementWrite }[],
  companyId: string,
  userId: string
) {
  const columns = PLACEMENT_COLUMNS.filter(
    (column) => rows[0]!.placement[column] !== undefined
  );
  const value = (column: PlacementColumn) =>
    sql`v.${sql.ref(column)}::${sql.raw(PLACEMENT_CASTS[column])}`;

  // execution-state write: the scheduler's placement, re-derived every run
  await sql`
    update "jobOperation" as o
    set ${sql.join([
      ...columns.map((c) => sql`${sql.ref(c)} = ${value(c)}`),
      sql`"updatedAt" = ${datetime.timestamp()}`,
      sql`"updatedBy" = ${userId}`
    ])}
    from (values ${sql.join(
      rows.map(
        (row) =>
          sql`(${sql.join([row.id, ...columns.map((c) => row.placement[c])])})`
      )
    )}) as v(${sql.join(["id", ...columns].map((c) => sql.ref(c)))})
    where o."id" = v."id"
      and o."companyId" = ${companyId}
      and ${
        columns.length === 0
          ? sql`true`
          : sql`(${sql.join(
              columns.map(
                (c) => sql`o.${sql.ref(c)} is distinct from ${value(c)}`
              ),
              sql` or `
            )})`
      }
  `.execute(trx);
}

/**
 * The jobs whose stored reservations a location write replaces: every job it
 * writes, and every job that threw while computing. The batch pre-pass placed
 * around all of the run's jobs as bookings about to be replaced, so a failed
 * job's stored ones must go too, or a batch can sit on top of one. The failed
 * job stays stamped stale, so the next wave plans it again.
 */
export function jobsClearingReservations(
  writes: Pick<JobWrites, "jobId">[],
  failedJobIds: string[]
): string[] {
  return [...new Set([...writes.map((w) => w.jobId), ...failedJobIds])];
}

/**
 * Serialize writers of one location's schedule: the first statement of every
 * transaction that rewrites the location's reservations. Taken before any
 * per-job lock, so the order is always location → job.
 */
export async function lockLocationSchedule(
  trx: Transaction<DB>,
  locationId: string
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`schedule:location:${locationId}`}, 0))`.execute(
    trx
  );
}

/**
 * Newest read wins. Under `lockLocationSchedule`: when a run that started
 * reading later than this one has already saved the location, this run read
 * older inputs and must write nothing (false). Otherwise record this run's
 * start as the location's last saved run (true) and let it write. MRP uses
 * the same rule (`newestRunSaves`).
 */
export async function claimLocationSave(
  trx: Transaction<DB>,
  scope: { companyId: string; locationId: string; runStartedAt: string }
): Promise<boolean> {
  const { companyId, locationId, runStartedAt } = scope;
  const lastSaved = await lastSavedScheduleRunStartedAt(trx, {
    companyId,
    locationId
  });
  if (!newestRunSaves(runStartedAt, lastSaved)) return false;
  await trx
    .insertInto("locationScheduleRun")
    .values({ locationId, companyId, lastRunStartedAt: runStartedAt })
    .onConflict((oc) =>
      oc
        .columns(["locationId", "companyId"])
        .doUpdateSet({ lastRunStartedAt: runStartedAt })
    )
    .execute();
  return true;
}

/**
 * Write a whole location run in ONE transaction: a partial write (one job's
 * reservations deleted but not re-inserted, or half the jobs on the new plan)
 * would free or double-book capacity for the next run.
 * `failedJobIds`: see `jobsClearingReservations`.
 * `runStartedAt`: the instant the run started, before it read anything
 * (`databaseNow`). A stale mark stamped after it is kept for the next
 * wave. When a run that started later already saved, nothing is written and
 * the result is `skipped` (`claimLocationSave`).
 */
export async function persistLocationWrites(
  db: Kysely<DB>,
  writes: JobWrites[],
  scope: {
    companyId: string;
    userId: string;
    locationId: string;
    runStartedAt: string;
  },
  failedJobIds: string[] = []
): Promise<{ skipped: boolean }> {
  // No early return for a run with no jobs: it still records its start, so an
  // older run that saves after it finds a newer start and skips. Every write
  // below loops over `chunks`, which yields nothing for an empty list.
  const { companyId, userId, locationId, runStartedAt } = scope;

  return await db.transaction().execute(async (trx) => {
    await lockLocationSchedule(trx, locationId);
    if (
      !(await claimLocationSave(trx, { companyId, locationId, runStartedAt }))
    ) {
      return { skipped: true };
    }

    const links = writes.flatMap((w) => w.materialLinks);
    for (const rows of chunks(links)) {
      // execution-state write: the scheduler re-derives each part's operation every run
      await sql`
        update "jobMaterial" as m
        set "jobOperationId" = v."jobOperationId"
        from (values ${sql.join(
          rows.map((r) => sql`(${r.materialId}, ${r.jobOperationId})`)
        )}) as v("id", "jobOperationId")
        where m."id" = v."id" and m."companyId" = ${companyId}
      `.execute(trx);
    }

    // The advisory lock serializes the rebuild per job: two runs for one job
    // can overlap (a retry racing a still-running invocation), and interleaved
    // delete/insert then violates jobOperationDependency_pk. onConflict
    // absorbs any edge that survives a race with trigger-rework's inserts.
    for (const { jobId, dependencies } of writes) {
      if (!dependencies) continue;
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`schedule:dependencies:${jobId}`}, 0))`.execute(
        trx
      );
      let deleteQuery = trx
        .deleteFrom("jobOperationDependency")
        .where("jobId", "=", jobId)
        .where("companyId", "=", companyId);
      // Rework operation dependencies are preserved.
      if (dependencies.reworkOpIds.length > 0) {
        deleteQuery = deleteQuery
          .where("operationId", "not in", dependencies.reworkOpIds)
          .where("dependsOnId", "not in", dependencies.reworkOpIds);
      }
      await deleteQuery.execute();
      for (const edges of chunks(dependencies.edges)) {
        await trx
          .insertInto("jobOperationDependency")
          .values(edges.map((e) => ({ ...e, jobId, companyId })))
          .onConflict((oc) =>
            oc.columns(["operationId", "dependsOnId"]).doNothing()
          )
          .execute();
      }
    }

    // Never re-open work that is finished (Done/Canceled) or in flight (In
    // Progress/Paused): only Waiting/Todo become Ready.
    for (const ids of chunks(writes.flatMap((w) => w.readyOperationIds))) {
      // execution-state write
      await trx
        .updateTable("jobOperation")
        .set({ status: "Ready" })
        .where("id", "in", ids)
        .where("companyId", "=", companyId)
        .where("status", "not in", [
          "Ready",
          "Done",
          "Canceled",
          "In Progress",
          "Paused"
        ])
        .execute();
    }

    // Rows that write the same columns go in one statement.
    const byShape = new Map<
      string,
      { id: string; placement: PlacementWrite }[]
    >();
    for (const row of writes.flatMap((w) => w.placements)) {
      const shape = PLACEMENT_COLUMNS.filter(
        (column) => row.placement[column] !== undefined
      ).join();
      const group = byShape.get(shape);
      if (group) group.push(row);
      else byShape.set(shape, [row]);
    }
    for (const group of byShape.values()) {
      for (const rows of chunks(group)) {
        await updatePlacements(trx, rows, companyId, userId);
      }
    }

    // Rebuild the jobs' live capacity reservations from this run's placements.
    // Batch-tagged rows are spared: a member job's regen must never destroy
    // the batch's coalesced reservation.
    for (const jobIds of chunks(
      jobsClearingReservations(writes, failedJobIds)
    )) {
      await trx
        .deleteFrom("capacityReservation")
        .where("jobId", "in", jobIds)
        .where("companyId", "=", companyId)
        .where("scenarioId", "is", null)
        .where("jobOperationBatchId", "is", null)
        .execute();
    }
    const reservations = writes.flatMap((w) =>
      w.reservations.map((p) => ({
        resourceKind: p.resourceKind,
        resourceId: p.resourceId,
        operationId: p.operationId,
        jobId: w.jobId,
        companyId,
        startAt: msToInstantIso(p.startAt),
        endAt: msToInstantIso(p.endAt),
        earliestStartAt:
          p.earliestStartAt !== undefined
            ? msToInstantIso(p.earliestStartAt)
            : null,
        scheduleNote: p.scheduleNote ?? null,
        workHours: p.workHours ?? null,
        isPlaceholder: p.isPlaceholder ?? false,
        createdBy: userId
      }))
    );
    for (const rows of chunks(reservations)) {
      await trx.insertInto("capacityReservation").values(rows).execute();
    }

    // The forecast, and the stale-schedule stamps cleared with it — only a
    // stamp this run saw: one stamped after the run started (a MARK racing
    // it) stays for the next wave. The scheduler is status-neutral: releasing
    // a job to Ready is the app's job-status flow, never a side effect of
    // scheduling.
    const seenStamp = sql`(j."scheduleOutdatedAt" is null or j."scheduleOutdatedAt" <= ${runStartedAt}::timestamptz)`;
    for (const rows of chunks(writes)) {
      await sql`
        update "job" as j
        set "projectedCompletionAt" = v."projectedCompletionAt"::timestamptz,
          "scheduleOutdatedReason" = case when ${seenStamp} then null else j."scheduleOutdatedReason" end,
          "scheduleOutdatedAt" = case when ${seenStamp} then null else j."scheduleOutdatedAt" end,
          "updatedAt" = ${datetime.timestamp()},
          "updatedBy" = ${userId}
        from (values ${sql.join(
          rows.map((w) => sql`(${w.jobId}, ${w.projectedCompletionAt})`)
        )}) as v("id", "projectedCompletionAt")
        where j."id" = v."id"
          and j."companyId" = ${companyId}
          and (
            j."projectedCompletionAt" is distinct from v."projectedCompletionAt"::timestamptz
            or (
              (j."scheduleOutdatedReason" is not null
                or j."scheduleOutdatedAt" is not null)
              and ${seenStamp}
            )
          )
      `.execute(trx);
    }
    return { skipped: false };
  });
}
