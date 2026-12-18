// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { activeJobStatuses, fetchAllFromTable } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { runLocationSchedule } from "@carbon/planning";
import { datetime } from "@carbon/utils/datetime";
import { NonRetriableError } from "inngest";
import { sql } from "kysely";
import { z } from "zod";
import { getJobDatabaseClient } from "../../../db";
import { inngest } from "../../client";
import { downtimeRecheckEvents } from "./downtime-rechecks";
import {
  processesOfWorkCenters,
  workCentersOnShift
} from "./shift-work-centers";

const log = getLogger("jobs", "schedule-replan");

// PostgREST .in() filters are URL-encoded — thousands of ids in one filter
// can exceed URL/statement limits and fail the whole step
const IN_FILTER_CHUNK_SIZE = 200;

// A recovery wave re-triggers this same function. Without a cap, a
// deterministic failure would retry forever, one cycle per debounce period.
const MAX_RECOVERY_ATTEMPTS = 3;

/** One job the regen flipped from on-time (or unforecast) to projected-late. */
type NewlyLateJob = {
  jobId: string;
  readableJobId: string | null;
  assignee: string | null;
  projectedCompletionAt: string | null;
};

type LocationRegenResult = {
  locationId: string;
  /** A newer run already saved the location: nothing written, nothing late. */
  skipped: boolean;
  jobsScheduled: number;
  conflictsDetected: number;
  newlyLate: NewlyLateJob[];
};

const chunkArray = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
};

const scheduleInputsChangedData = z.object({
  companyId: z.string().min(1),
  kind: z.enum([
    "ability",
    "shift",
    "employee-shift",
    "work-center",
    "location",
    "reorder",
    "people"
  ]),
  reason: z.string(),
  entityId: z.string().optional(),
  continuation: z.boolean().optional(),
  // Set only by the wave's own onFailure recovery send; a normal carry-over
  // continuation leaves it unset so the counter resets on real progress
  recoveryAttempt: z.number().int().min(0).optional()
});

/**
 * The work centers whose hours come from this shift (`workCentersOnShift`) and
 * the processes they run, or null when the shift is not the company's.
 */
async function loadShiftScope(
  serviceRole: ReturnType<typeof getCarbonServiceRole>,
  companyId: string,
  shiftId: string
): Promise<{ workCenterIds: string[]; processIds: string[] } | null> {
  const [shift, workCenters, links, activeShifts, processes] =
    await Promise.all([
      serviceRole
        .from("shift")
        .select("id, locationId")
        .eq("id", shiftId)
        .eq("companyId", companyId)
        .maybeSingle(),
      fetchAllFromTable<{
        id: string;
        locationId: string | null;
        alwaysOn: boolean;
      }>(serviceRole, "workCenter", "id, locationId, alwaysOn", (query) =>
        query.eq("companyId", companyId).eq("active", true).order("id")
      ),
      fetchAllFromTable<{ workCenterId: string; shiftId: string }>(
        serviceRole,
        "workCenterShift",
        "workCenterId, shiftId",
        (query) =>
          query
            .eq("companyId", companyId)
            .order("workCenterId")
            .order("shiftId")
      ),
      fetchAllFromTable<{ id: string }>(serviceRole, "shift", "id", (query) =>
        query.eq("companyId", companyId).eq("active", true).order("id")
      ),
      fetchAllFromTable<{ workCenterId: string; processId: string }>(
        serviceRole,
        "workCenterProcess",
        "workCenterId, processId",
        (query) =>
          query
            .eq("companyId", companyId)
            .order("workCenterId")
            .order("processId")
      )
    ]);
  const failed =
    shift.error ??
    workCenters.error ??
    links.error ??
    activeShifts.error ??
    processes.error;
  if (failed) {
    throw new Error(
      `Failed to load the shift's work centers: ${failed.message}`
    );
  }
  if (!shift.data) return null;
  const workCenterIds = workCentersOnShift({
    shift: { id: shift.data.id, locationId: shift.data.locationId },
    workCenters: workCenters.data ?? [],
    workCenterShifts: links.data ?? [],
    activeShiftIds: new Set((activeShifts.data ?? []).map((row) => row.id))
  });
  return {
    workCenterIds,
    processIds: processesOfWorkCenters({
      workCenterIds,
      workCenterProcesses: processes.data ?? []
    })
  };
}

/**
 * Reactive replanning, part 1 — MARK (immediate, cheap).
 *
 * When a scheduling input changes (shift assignment, qualification, work
 * center, location timezone), stamp the company's active jobs as
 * schedule-outdated with the reason. The boards surface the reason
 * immediately; nothing is recomputed here. The affected set is scoped per
 * change kind (see compute-affected-jobs) so e.g. a qualification change in
 * a company with no gated operations stamps nothing and no wave work runs;
 * kinds that genuinely touch everything (location timezone, reorder) stamp
 * company-wide.
 */
export const markScheduleStaleFunction = inngest.createFunction(
  {
    id: "mark-schedule-stale",
    retries: 2,
    concurrency: { limit: 1, key: "event.data.companyId" },
    triggers: { event: "carbon/schedule.inputs.changed" }
  },
  async ({ event, step }) => {
    const parsed = scheduleInputsChangedData.safeParse(event.data);
    if (!parsed.success) {
      // A malformed event would otherwise silently over-scope to a
      // company-wide stamp (or no-op); fail loudly instead
      throw new NonRetriableError(
        `Invalid schedule.inputs.changed payload: ${parsed.error.message}`
      );
    }
    const { companyId, kind, reason, entityId, continuation } = parsed.data;

    // Wave continuations only re-trigger the wave; the remaining jobs are
    // already stamped. Re-marking here would stamp the whole company again
    // and the batch carry-over would never drain.
    if (continuation) {
      return { stamped: 0, scope: "continuation" };
    }

    if (kind === "work-center" && !entityId) {
      // Can't scope without the id — stamping company-wide is safe but
      // over-broad, so make the fallback visible
      log.warning(
        "work-center change without entityId — stamping company-wide",
        { companyId, reason }
      );
    }

    const serviceRole = getCarbonServiceRole();

    // Which jobs does this change actually touch?
    // - ability (with id)      -> jobs with unfinished ops on THAT ability's process
    // - ability/shift/employee-shift (no id) -> jobs with unfinished ops on ANY
    //   ability-gated process (people-availability changes only matter to gated work;
    //   a company with zero gated ops is untouched)
    // - shift (with id)        -> the gated jobs above PLUS jobs with unfinished ops
    //   on the work centers that run the shift, or on the processes they run
    // - work-center (with id)  -> jobs with unfinished ops assigned to that work center
    // - people (with id)         -> same as work-center (entityId = the assigned workCenterId)
    // - people (no id)           -> absence of an unassigned person; only gated ops care
    // - location/reorder       -> everything (timezone/order changes affect all placements)
    const affectedJobIds = await step.run("compute-affected-jobs", async () => {
      const gatedKinds = ["ability", "shift", "employee-shift"];

      let processIds: string[] | null = null;
      if (kind === "ability" && entityId) {
        const ability = await serviceRole
          .from("ability")
          .select("processId")
          .eq("id", entityId)
          .eq("companyId", companyId)
          .maybeSingle();
        processIds = ability.data?.processId ? [ability.data.processId] : [];
      } else if (
        gatedKinds.includes(kind) ||
        (kind === "people" && !entityId)
      ) {
        const gated = await serviceRole
          .from("process")
          .select("id")
          .eq("companyId", companyId)
          .eq("requiresAbility", true);
        processIds = (gated.data ?? []).map((p) => p.id);
      }

      // A shift is also machine hours: the ops on the work centers that run
      // it re-plan too, gated or not, and so do the ops of the processes those
      // work centers run (an unstarted op can move onto one of them).
      let shiftWorkCenterIds: string[] = [];
      let shiftProcessIds: string[] = [];
      if (kind === "shift" && entityId) {
        const scope = await loadShiftScope(serviceRole, companyId, entityId);
        if (scope === null) return null; // unknown shift: re-plan everything
        shiftWorkCenterIds = scope.workCenterIds;
        shiftProcessIds = scope.processIds;
      }

      if (
        processIds !== null ||
        ((kind === "work-center" || kind === "people") && entityId)
      ) {
        const filters: {
          column: "processId" | "workCenterId";
          values: string[];
        }[] =
          processIds !== null
            ? [
                {
                  column: "processId",
                  values: [...new Set([...processIds, ...shiftProcessIds])]
                },
                { column: "workCenterId", values: shiftWorkCenterIds }
              ]
            : [{ column: "workCenterId", values: [entityId as string] }];
        const jobIds = new Set<string>();
        for (const { column, values } of filters) {
          // Chunk the .in() filter so a large set can't blow past
          // PostgREST's URL limits
          for (const chunk of chunkArray(values, IN_FILTER_CHUNK_SIZE)) {
            const ops = await fetchAllFromTable<{ jobId: string }>(
              serviceRole,
              "jobOperation",
              "jobId",
              (query) =>
                query
                  .eq("companyId", companyId)
                  .not("status", "in", '("Done","Canceled")')
                  .in(column, chunk)
            );
            if (ops.error) {
              throw new Error(
                `Failed to compute affected jobs: ${ops.error.message}`
              );
            }
            for (const op of ops.data ?? []) {
              jobIds.add(op.jobId);
            }
          }
        }
        return [...jobIds]; // empty = nothing affected
      }

      return null; // company-wide (location, reorder, or no way to scope)
    });

    const stamp = await step.run("stamp-affected-jobs", async () => {
      if (affectedJobIds !== null && affectedJobIds.length === 0) {
        return { stamped: 0, scope: "none" };
      }

      // Chunk the id list (thousands of affected jobs in one statement would
      // be one huge parameter list)
      const jobIdChunks: (string[] | null)[] =
        affectedJobIds !== null
          ? chunkArray(affectedJobIds, IN_FILTER_CHUNK_SIZE)
          : [null];

      // Stamped on the database clock: a schedule run compares the mark with
      // its own start, read from the same clock (`runStartedAt`).
      const db = getJobDatabaseClient();
      let stamped = 0;
      for (const jobIdChunk of jobIdChunks) {
        const result = await db
          .updateTable("job")
          .set({
            scheduleOutdatedReason: reason,
            scheduleOutdatedAt: sql<string>`now()`
          })
          .where("companyId", "=", companyId)
          .where("status", "in", [...activeJobStatuses])
          .$if(jobIdChunk !== null, (query) =>
            query.where("id", "in", jobIdChunk ?? [])
          )
          .executeTakeFirst();
        stamped += Number(result.numUpdatedRows);
      }

      return {
        stamped,
        scope: affectedJobIds === null ? "company" : "scoped"
      };
    });

    // A machine still down when its dispatch's planned end passes stays down
    // (`staysDownPastPlannedEnd`), but no write happens at that instant. Book
    // this change again for then, so the work center re-plans when it does.
    if (kind === "work-center" && entityId) {
      const rechecks = await step.run("find-downtime-rechecks", () =>
        downtimeRechecks(serviceRole, companyId, entityId)
      );
      if (rechecks.length > 0) {
        await step.sendEvent("book-downtime-rechecks", rechecks);
      }
      return { ...stamp, downtimeRechecks: rechecks.length };
    }

    return stamp;
  }
);

/**
 * The rechecks to book for a work center (`downtimeRecheckEvents`): reads the
 * company's open offline dispatches whose planned end is still ahead, and
 * which of them take this work center down through the join table.
 */
async function downtimeRechecks(
  serviceRole: ReturnType<typeof getCarbonServiceRole>,
  companyId: string,
  workCenterId: string
) {
  const dispatches = await serviceRole
    .from("maintenanceDispatch")
    .select(
      "id, workCenterId, plannedEndTime, actualEndTime, status, oeeImpact"
    )
    .eq("companyId", companyId)
    .eq("takesWorkCenterOffline", true)
    .not("status", "in", '("Completed","Cancelled")')
    .is("actualEndTime", null)
    .gt("plannedEndTime", datetime.timestamp());
  if (dispatches.error) {
    throw new Error(
      `Failed to read open maintenance dispatches: ${dispatches.error.message}`
    );
  }
  if (dispatches.data.length === 0) return [];

  const joined = await serviceRole
    .from("maintenanceDispatchWorkCenter")
    .select("maintenanceDispatchId")
    .eq("companyId", companyId)
    .eq("workCenterId", workCenterId)
    .in(
      "maintenanceDispatchId",
      dispatches.data.map((d) => d.id)
    );
  if (joined.error) {
    throw new Error(
      `Failed to read the work centers of maintenance dispatches: ${joined.error.message}`
    );
  }

  return downtimeRecheckEvents({
    companyId,
    workCenterId,
    dispatches: dispatches.data,
    joinedDispatchIds: new Set(
      joined.data.map((row) => row.maintenanceDispatchId)
    )
  });
}

/**
 * Reactive replanning, part 2 — WAVE (debounced, per company).
 *
 * Debounce coalesces a burst of input changes into ONE wave: the timer resets
 * on every event, and the 10m ceiling guarantees a wave at least that often
 * under a continuous stream of edits. 30s is affordable because regen is
 * idempotent and whole-location — there is no frozen-set to get wrong.
 *
 * The wave groups the stale jobs by LOCATION and regenerates each affected
 * location in full (the scheduler is a whole-location forward simulation).
 * No pre-clear and no wave-side flag-clearing: the engine's reservation-
 * exclusion list replaces the clear, and each engine run clears its own job's
 * stale stamp on completion (fixing the stuck-stamp + lost-update defects by
 * construction — a regen always covers the whole location). Manually scheduled
 * operations are preserved by the engine as always.
 */
export const scheduleReplanWaveFunction = inngest.createFunction(
  {
    id: "schedule-replan-wave",
    retries: 1,
    debounce: {
      key: "event.data.companyId",
      period: "30s",
      timeout: "10m"
    },
    // env scope + the "schedule:" key serializes waves per company. A
    // user-triggered regen runs in-process in the ERP and does not share this
    // key: the location write's advisory lock (persistLocationWrites)
    // serializes the two writers for one location.
    concurrency: {
      limit: 1,
      scope: "env",
      key: '"schedule:" + event.data.companyId'
    },
    // A regen is idempotent, so a died run just needs re-running; the jobs are
    // still stamped, so a continuation regenerates exactly their locations.
    onFailure: async ({ event, step }) => {
      const companyId = event.data.event.data?.companyId;
      if (!companyId) return;
      // Bounded: this event re-triggers THIS function, so an unbounded
      // recovery turns a deterministic failure into an endless retry loop
      const attempt = (event.data.event.data?.recoveryAttempt ?? 0) + 1;
      if (attempt > MAX_RECOVERY_ATTEMPTS) {
        log.error(
          "Replan wave recovery exhausted — jobs stay stale until the nightly sweep",
          { companyId, attempts: attempt - 1 }
        );
        return;
      }
      await step.sendEvent("recover-replan-wave", {
        name: "carbon/schedule.inputs.changed",
        data: {
          companyId,
          kind: "reorder",
          reason: "Replan wave recovery",
          continuation: true,
          recoveryAttempt: attempt
        }
      });
    },
    triggers: { event: "carbon/schedule.inputs.changed" }
  },
  async ({ event, step }) => {
    const { companyId, reason } = event.data;
    const serviceRole = getCarbonServiceRole();

    const locationIds = await step.run("get-stale-locations", async () => {
      // fetchAllFromTable pages past PostgREST's 1000-row cap; distinct in TS.
      const result = await fetchAllFromTable<{ locationId: string }>(
        serviceRole,
        "job",
        "locationId",
        (query) =>
          query
            .eq("companyId", companyId)
            .in("status", ["Ready", "In Progress", "Paused"])
            .not("scheduleOutdatedAt", "is", null)
      );
      if (result.error) {
        throw new Error(
          `Failed to load stale locations: ${result.error.message}`
        );
      }
      return [...new Set((result.data ?? []).map((j) => j.locationId))];
    });

    if (locationIds.length === 0) {
      return { locations: 0 };
    }

    // Regenerate each affected location in full, sequentially. The engine
    // clears each job's stale stamp per run and returns the newly-late jobs.
    const results: LocationRegenResult[] = [];
    for (const locationId of locationIds) {
      const result = await step.run(`regen-${locationId}`, async () => {
        // Regenerate the location IN-PROCESS (Node). Idempotent, so an Inngest
        // retry just re-runs it.
        try {
          return await runLocationSchedule({
            db: getJobDatabaseClient(),
            client: serviceRole,
            locationId,
            companyId,
            userId: "system"
          });
        } catch (err) {
          log.error("Location regen failed", {
            companyId,
            locationId,
            error: err
          });
          return null;
        }
      });
      if (result) {
        results.push(result);
      }
    }

    const jobsScheduled = results.reduce(
      (sum, r) => sum + (r.jobsScheduled ?? 0),
      0
    );
    const conflictsDetected = results.reduce(
      (sum, r) => sum + (r.conflictsDetected ?? 0),
      0
    );
    // A skipped run wrote nothing, so it has no newly-late jobs to report
    // (it returns none); the run that saved reported its own.
    const newlyLate = results.flatMap((r) =>
      r.skipped ? [] : (r.newlyLate ?? [])
    );

    // One digest per assignee for the jobs this wave flipped to projected-late.
    // Unassigned jobs are skipped in v1 (they still get badges/flags). This is
    // edge-triggered by construction (the engine's before/after delta), so a
    // second identical regen produces no entries and nothing is sent.
    const jobIdsByAssignee = new Map<string, string[]>();
    for (const job of newlyLate) {
      if (!job.assignee) continue;
      const list = jobIdsByAssignee.get(job.assignee) ?? [];
      list.push(job.jobId);
      jobIdsByAssignee.set(job.assignee, list);
    }

    for (const [userId, jobIds] of jobIdsByAssignee) {
      await step.sendEvent(`notify-newly-late-${userId}`, {
        name: "carbon/notify",
        data: {
          event: NotificationEvent.JobsProjectedLate,
          companyId,
          documentIds: jobIds,
          recipient: { type: "user", userId },
          body: reason
        }
      });
    }

    return {
      locations: locationIds.length,
      locationsSkipped: results.filter((r) => r.skipped).length,
      jobsScheduled,
      conflictsDetected,
      newlyLate: newlyLate.length
    };
  }
);
