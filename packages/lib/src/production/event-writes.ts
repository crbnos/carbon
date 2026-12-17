// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shop-floor timer's row writes: a production event started or ended, a
// Machine press, and the PostgREST-shaped responses they return. The checks
// that come before them are `startOperationTimer` (`./timer`).

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { classify, NO_ROW_CODE } from "@carbon/database/database-error";
import { toJson } from "@carbon/database/json";
import {
  lockMachinePress,
  recordManualMachinePress
} from "@carbon/database/machine-time";
import { getLogger } from "@carbon/logger";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { nanoid } from "nanoid";
import type { WorkSource } from "../telemetry/capture";
import { trackWorkEvent } from "../telemetry/capture";
import {
  type EndedMachineTime,
  type MachineOccupant,
  blockingOccupant,
  machineBusyMessage,
  occupantFromRow,
  otherOccupants
} from "./occupancy";
import { JOB_PAUSED_REFUSAL } from "./shop-floor";

const log = getLogger("lib", "production-timer");

type Client = SupabaseClient<Database>;

export type ProductionEventType =
  Database["public"]["Enums"]["productionEventType"];

/** The code of a write refused because another one holds what it needs. */
export const CONFLICT_CODE = "CARBON_CONFLICT";

/** The code of a Start refused because the operation's job is Paused. */
export const JOB_PAUSED_CODE = "CARBON_JOB_PAUSED";

/** Whether a Start write was refused because the operation's job is Paused. */
export function refusedAsPaused(error: unknown) {
  return (error as { code?: string } | null)?.code === JOB_PAUSED_CODE;
}

/**
 * A `{ data, error }` failure shaped like a PostgREST response, for when a
 * caller-supplied record id does not belong to the caller's company. Callers
 * of these services pass service-role clients, so the companyId check is the
 * only tenant boundary — a miss must stop the write, not no-op past it.
 */
export function notFoundResponse(message: string) {
  return {
    data: null,
    error: {
      name: "PostgrestError",
      message,
      details: "",
      hint: "",
      code: NO_ROW_CODE
    } as PostgrestError,
    count: null,
    status: 404,
    statusText: "Not Found"
  };
}

function conflictResponse(message: string) {
  return {
    data: null,
    error: {
      name: "PostgrestError",
      message,
      details: "",
      hint: "",
      code: CONFLICT_CODE
    } as PostgrestError,
    count: null,
    status: 409,
    statusText: "Conflict"
  };
}

function pausedResponse() {
  return {
    data: null,
    error: {
      name: "PostgrestError",
      message: JOB_PAUSED_REFUSAL,
      details: "",
      hint: "",
      code: JOB_PAUSED_CODE
    } as PostgrestError,
    count: null,
    status: 422,
    statusText: "Unprocessable Entity"
  };
}

/**
 * The jobs of these operations, each job row locked until the transaction
 * ends. A pause writes the job's status, so it waits for time written in the
 * same transaction to commit, and its sweep then stops that time. A write
 * that comes second waits for the pause, then reads Paused here. Take it after
 * `lockMachinePress`: the sensor sync locks the work center's device first,
 * then its insert moves a Ready job In Progress.
 */
export async function lockOperationJobs(
  trx: KyselyTx,
  args: { companyId: string; jobOperationIds: string[] }
) {
  return trx
    .selectFrom("jobOperation")
    .innerJoin("job", (join) =>
      join
        .onRef("job.id", "=", "jobOperation.jobId")
        .onRef("job.companyId", "=", "jobOperation.companyId")
    )
    .select([
      "jobOperation.id as jobOperationId",
      "jobOperation.jobOperationBatchId",
      "job.status as jobStatus"
    ])
    .where("jobOperation.id", "in", args.jobOperationIds)
    .where("jobOperation.companyId", "=", args.companyId)
    .orderBy("job.id")
    .forNoKeyUpdate("job")
    .execute();
}

/** A Start on a Paused job, other than the batch timer of its operation. */
class JobPaused extends Error {}

/**
 * Locks the operation's job (`lockOperationJobs`) and throws `JobPaused` when
 * its job is Paused, as `StartGates.jobPaused` decides. A batched operation
 * follows its batch: only the timer of the batch it is in now may start. A
 * Start that read the operation before a batch took it in, or after it left
 * one, carries another batch and is refused.
 */
async function refuseOnPausedJob(trx: KyselyTx, data: StartData) {
  const [job] = await lockOperationJobs(trx, {
    companyId: data.companyId,
    jobOperationIds: [data.jobOperationId]
  });
  const batchTimer =
    !!job?.jobOperationBatchId &&
    data.jobOperationBatchId === job.jobOperationBatchId;
  if (job && job.jobStatus === "Paused" && !batchTimer) {
    throw new JobPaused();
  }
}

/** Whether a production event already records this serial (its tracked activity output). */
async function timerRecordsEntity(
  client: Client,
  productionEventId: string,
  trackedEntityId: string,
  companyId: string
) {
  const activities = await client
    .from("trackedActivity")
    .select("id")
    .eq("sourceDocument", "Production Event")
    .eq("sourceDocumentId", productionEventId)
    .eq("companyId", companyId);
  const activityIds = activities.data?.map((activity) => activity.id) ?? [];
  if (activityIds.length === 0) return false;
  const output = await client
    .from("trackedActivityOutput")
    .select("trackedActivityId")
    .in("trackedActivityId", activityIds)
    .eq("trackedEntityId", trackedEntityId)
    .eq("companyId", companyId)
    .limit(1);
  return (output.data?.length ?? 0) > 0;
}

export async function endProductionEvent(
  client: Client,
  data: {
    id: string;
    endTime: string;
    employeeId: string;
    companyId: string;
    /** Why the timer is paused (a pause the operator chose). */
    pauseReasonId?: string;
    notes?: string;
  }
) {
  // Only an open event ends: a repeated End must not move its end time.
  return client
    .from("productionEvent")
    .update({
      endTime: data.endTime,
      updatedBy: data.employeeId,
      ...(data.pauseReasonId ? { pauseReasonId: data.pauseReasonId } : {}),
      ...(data.notes ? { notes: data.notes } : {})
    })
    .eq("id", data.id)
    .eq("companyId", data.companyId)
    .is("endTime", null)
    .select("*");
}

/** A Machine press refused to end an event (already ended, or started later). */
class MachineEventNotEnded extends Error {}

/**
 * Ends an operator's open Machine event with a press: the press ends every
 * open Machine event on the work center, this one included, in one
 * transaction. Null when the event is no longer open, or the press could not
 * end it (it starts after the press), and then nothing was ended. Skips RLS:
 * the caller checks that the user may update production events first.
 */
export async function endMachineProductionEvent(
  db: Kysely<KyselyDatabase>,
  args: {
    id: string;
    workCenterId: string;
    companyId: string;
    userId: string;
    /** Why the timer is paused: written on `id` only, never the press's others. */
    pauseReasonId?: string;
    notes?: string;
  }
) {
  try {
    return await db.transaction().execute(async (trx) => {
      await lockMachinePress(trx, args);
      const open = await trx
        .selectFrom("productionEvent")
        .select("id")
        .where("id", "=", args.id)
        .where("companyId", "=", args.companyId)
        .where("endTime", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!open) throw new MachineEventNotEnded();
      const press = await recordManualMachinePress(trx, args);
      if (!press.endedEventIds.includes(args.id)) {
        throw new MachineEventNotEnded();
      }
      if (args.pauseReasonId || args.notes) {
        await trx
          .updateTable("productionEvent")
          .set({
            ...(args.pauseReasonId
              ? { pauseReasonId: args.pauseReasonId }
              : {}),
            ...(args.notes ? { notes: args.notes } : {})
          })
          .where("id", "=", args.id)
          .where("companyId", "=", args.companyId)
          .execute();
      }
      return press;
    });
  } catch (error) {
    if (error instanceof MachineEventNotEnded) return null;
    throw error;
  }
}

// The productionEvent insert rule (`sync_set_job_operation_in_progress`) marks
// the operation In Progress, and its job when Ready. A batch member can start
// while its job is still Draft or Planned (the batch is what is released), so
// that job is marked here, with the service role: a caller with Create but not
// Edit would update no row. Best effort: never undoes the event. Returns the
// job when this Start moved it: only one concurrent Start can match the
// Draft / Planned filter, so the job is released once.
async function markUnreleasedJobInProgress(
  serviceRole: Client,
  args: { jobOperationId: string; userId: string; companyId: string }
): Promise<string | null> {
  const { jobOperationId, companyId } = args;
  const op = await serviceRole
    .from("jobOperation")
    .select("jobId")
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (op.error || !op.data?.jobId) {
    if (op.error)
      log.warning("Could not read the started operation's job", {
        companyId,
        jobOperationId,
        error: op.error
      });
    return null;
  }
  const moved = await serviceRole
    .from("job")
    .update({ status: "In Progress", updatedBy: args.userId })
    .eq("id", op.data.jobId)
    .eq("companyId", companyId)
    .in("status", ["Draft", "Planned"])
    .select("id");
  if (moved.error) {
    log.error("Failed to mark the started job In Progress", {
      companyId,
      jobId: op.data.jobId,
      error: moved.error
    });
    return null;
  }
  return moved.data.length > 0 ? op.data.jobId : null;
}

/**
 * Every record id a production event references must belong to the event's
 * company. `startProductionEvent` is called with a service-role client (the
 * QR start route) as well as the user client, and a foreign id here would
 * attach another tenant's operation, work center, batch or serial to this
 * company's timer and genealogy. One scoped query per id type.
 */
async function verifyProductionEventRefs(
  client: Client,
  args: {
    companyId: string;
    jobOperationId: string;
    workCenterId?: string;
    jobOperationBatchId?: string;
    trackedEntityId?: string;
  }
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { companyId } = args;
  const [operation, workCenter, batch, entity] = await Promise.all([
    client
      .from("jobOperation")
      .select("id")
      .eq("id", args.jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle(),
    args.workCenterId
      ? client
          .from("workCenter")
          .select("id")
          .eq("id", args.workCenterId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    args.jobOperationBatchId
      ? client
          .from("jobOperationBatch")
          .select("id")
          .eq("id", args.jobOperationBatchId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    args.trackedEntityId
      ? client
          .from("trackedEntity")
          .select("id")
          .eq("id", args.trackedEntityId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null
  ]);

  const missing = [
    !operation.data && "Job operation",
    workCenter && !workCenter.data && "Work center",
    batch && !batch.data && "Operation batch",
    entity && !entity.data && "Tracked entity"
  ].filter(Boolean) as string[];

  if (missing.length > 0) {
    log.warning(
      "startProductionEvent: referenced record not found in company",
      {
        companyId,
        missing,
        jobOperationId: args.jobOperationId,
        workCenterId: args.workCenterId,
        jobOperationBatchId: args.jobOperationBatchId,
        trackedEntityId: args.trackedEntityId,
        error:
          operation.error ?? workCenter?.error ?? batch?.error ?? entity?.error
      }
    );
    return { ok: false, message: `${missing[0]} not found` };
  }

  return { ok: true };
}

/** The clients a timer write takes (`TimerDeps` has the same three). */
export type EventWriteDeps = {
  /** Reads: the caller's client or the service role. */
  client: Client;
  /** Marks a batch member's unreleased job In Progress after a Start. */
  serviceRole: Client;
  /** Every Start's insert, in one transaction; a Machine press with it. Skips RLS. */
  db: () => Kysely<KyselyDatabase>;
  /**
   * Runs when a Start moved a Draft or Planned job In Progress: a release no
   * release path saw. The apps create the job's first article lots here.
   */
  onJobReleased?: (jobId: string) => Promise<unknown>;
};

type StartData = {
  jobOperationId: string;
  type: ProductionEventType;
  workCenterId?: string;
  startTime: string;
  employeeId: string;
  companyId: string;
  createdBy: string;
  // Tags the event as part of an operation batch (sliced per-member at completion).
  jobOperationBatchId?: string;
};

/** The tracked activity that records which unit an event built, and its output. */
async function insertEventActivity(
  trx: KyselyTx,
  data: StartData,
  eventId: string,
  trackedEntityId: string,
  unitIndex: number | undefined
) {
  const operation = await trx
    .selectFrom("jobOperation")
    .select(["description", "jobId"])
    .where("id", "=", data.jobOperationId)
    .where("companyId", "=", data.companyId)
    .executeTakeFirstOrThrow();
  const activityId = nanoid();
  await trx
    .insertInto("trackedActivity")
    .values({
      id: activityId,
      type: `${operation.description} (${data.type})`,
      sourceDocument: "Production Event",
      sourceDocumentId: eventId,
      attributes: toJson({
        Job: operation.jobId,
        "Job Operation": data.jobOperationId,
        "Production Event": eventId,
        "Work Center": data.workCenterId,
        Employee: data.employeeId,
        // The unit this event built, so traceability can scope this activity's
        // step records to just this unit (see get_job_operation_step_records).
        ...(typeof unitIndex === "number" ? { Unit: unitIndex } : {})
      }),
      companyId: data.companyId,
      createdBy: data.createdBy
    })
    .execute();
  await trx
    .insertInto("trackedActivityOutput")
    .values({
      trackedActivityId: activityId,
      trackedEntityId,
      quantity: 1,
      companyId: data.companyId,
      createdBy: data.createdBy
    })
    .execute();
}

/** What every Start does once its event committed. */
async function afterStart(
  deps: EventWriteDeps,
  data: StartData,
  eventId: string,
  source: WorkSource
) {
  const released = await markUnreleasedJobInProgress(deps.serviceRole, {
    jobOperationId: data.jobOperationId,
    userId: data.createdBy,
    companyId: data.companyId
  });
  if (released && deps.onJobReleased) {
    try {
      await deps.onJobReleased(released);
    } catch (error) {
      log.error("Failed to run the release follow-up of a started job", {
        companyId: data.companyId,
        jobId: released,
        error
      });
    }
  }
  trackWorkEvent("job_operation_started", {
    companyId: data.companyId,
    userId: data.createdBy,
    productionEventId: eventId,
    jobOperationId: data.jobOperationId,
    eventType: data.type,
    source
  });
}

/**
 * Starts a Setup, Labor or Machine event with no press. The event, and on a
 * unit its tracked activity and the activity's output, commit in one
 * transaction over `deps.db`, which skips RLS: the caller checks that the user
 * may create production events first. Refused (`refusedAsPaused`) on a
 * Paused job, read under the job's row lock (`lockOperationJobs`), unless it
 * is the timer of the batch its operation is in now.
 */
export async function startProductionEvent(
  deps: EventWriteDeps,
  data: StartData,
  trackedEntityId: string | undefined,
  unitIndex?: number,
  /** `mes_qr` when the operator scanned a traveller rather than tapping a station. */
  source: WorkSource = "mes"
) {
  const { client } = deps;
  const refs = await verifyProductionEventRefs(client, {
    companyId: data.companyId,
    jobOperationId: data.jobOperationId,
    workCenterId: data.workCenterId,
    jobOperationBatchId: data.jobOperationBatchId,
    trackedEntityId
  });
  if (!refs.ok) return notFoundResponse(refs.message);

  // A Setup or Labor timer the operator already has running on this operation
  // is returned, not started again: a double-tap, or a second device, would
  // otherwise count the labor twice. The partial unique index on open events
  // refuses an insert that races past this read; that start returns the
  // running timer too.
  const isTimer = data.type === "Setup" || data.type === "Labor";
  const runningTimer = async () => {
    const running = await client
      .from("productionEvent")
      .select("*")
      .eq("jobOperationId", data.jobOperationId)
      .eq("type", data.type)
      .eq("employeeId", data.employeeId)
      .eq("companyId", data.companyId)
      .is("endTime", null)
      .limit(1);
    if (running.error) return { data: null, error: running.error };
    const row = running.data[0];
    if (!row) return null;
    if (!trackedEntityId) return { data: [row], error: null };
    // A serial start must record that serial; a timer running for another
    // unit is refused rather than reported as this unit's start.
    return (await timerRecordsEntity(
      client,
      row.id,
      trackedEntityId,
      data.companyId
    ))
      ? { data: { id: row.id }, error: null }
      : conflictResponse(
          `A ${data.type.toLowerCase()} timer is already running on this operation for another unit. Stop it before starting this one.`
        );
  };
  const raced = (error: unknown) =>
    isTimer && classify(error)?.kind === "duplicate";

  if (isTimer) {
    const running = await runningTimer();
    if (running) return running;
  }

  // The insert and the paused check commit together under the job's lock:
  // a Start that read Ready before a pause either commits first, and the
  // pause's sweep stops it, or reads Paused here.
  let eventId: string;
  try {
    eventId = await deps
      .db()
      .transaction()
      .execute(async (trx) => {
        await refuseOnPausedJob(trx, data);
        const inserted = await trx
          .insertInto("productionEvent")
          .values(data)
          .returning("id")
          .executeTakeFirstOrThrow();
        if (trackedEntityId) {
          await insertEventActivity(
            trx,
            data,
            inserted.id,
            trackedEntityId,
            unitIndex
          );
        }
        return inserted.id;
      });
  } catch (error) {
    if (error instanceof JobPaused) return pausedResponse();
    if (raced(error)) {
      return (await runningTimer()) ?? { data: null, error };
    }
    log.error("Failed to start the event", {
      companyId: data.companyId,
      jobOperationId: data.jobOperationId,
      trackedEntityId,
      error
    });
    return { data: null, error };
  }
  await afterStart(deps, data, eventId, source);
  return { data: { id: eventId }, error: null };
}

/** A one-job work center held by another occupant refused the Start. */
class MachineBusy extends Error {}

/**
 * The work center's switch and its open Machine time, read in the caller's
 * transaction. Call it after `lockMachinePress`: a read before the lock
 * protects nothing (concurrency rule). Null when the work center is not
 * this company's.
 */
export async function readMachineOccupancy(
  trx: KyselyTx,
  args: { workCenterId: string; companyId: string }
): Promise<{ oneJobAtATime: boolean; occupants: MachineOccupant[] } | null> {
  const workCenter = await trx
    .selectFrom("workCenter")
    .select("oneJobAtATime")
    .where("id", "=", args.workCenterId)
    .where("companyId", "=", args.companyId)
    .executeTakeFirst();
  if (!workCenter) return null;
  const rows = await trx
    .selectFrom("workCenterOccupancy")
    .select([
      "productionEventId",
      "jobOperationId",
      "jobOperationBatchId",
      "jobReadableId",
      "operationDescription",
      "employeeName",
      "isSensor"
    ])
    .where("workCenterId", "=", args.workCenterId)
    .where("companyId", "=", args.companyId)
    .orderBy("startTime")
    .execute();
  return {
    oneJobAtATime: workCenter.oneJobAtATime,
    occupants: rows.flatMap((row) => occupantFromRow(row) ?? [])
  };
}

/**
 * A Machine start on a work center: the press, which ends the work center's
 * open machine time, the new event and its tracked activity commit in one
 * transaction, at the press time read under the press locks. If any of it
 * fails, nothing was ended. On a work center set to one job at a time, open
 * machine time of another occupant refuses the Start (`busy`) before the
 * press ends anything. A Paused job, read under the job's row lock
 * (`lockOperationJobs`), refuses it too (`refusedAsPaused`), unless it is the
 * timer of the batch its operation is in now. Skips RLS: the caller checks
 * that the user may create production events first.
 */
export async function startMachineProductionEvent(
  deps: EventWriteDeps,
  data: StartData & { workCenterId: string },
  trackedEntityId: string | undefined,
  unitIndex?: number,
  source: WorkSource = "mes"
): Promise<
  | {
      data: {
        id: string;
        endedEventIds: string[];
        endedMachineTime: EndedMachineTime[];
      };
      error: null;
      busy?: undefined;
    }
  | { data: null; error: unknown; busy?: string }
> {
  const refs = await verifyProductionEventRefs(deps.client, {
    companyId: data.companyId,
    jobOperationId: data.jobOperationId,
    workCenterId: data.workCenterId,
    jobOperationBatchId: data.jobOperationBatchId,
    trackedEntityId
  });
  if (!refs.ok) return notFoundResponse(refs.message);

  try {
    const started = await deps
      .db()
      .transaction()
      .execute(async (trx) => {
        const workCenter = {
          workCenterId: data.workCenterId,
          companyId: data.companyId
        };
        await lockMachinePress(trx, workCenter);
        await refuseOnPausedJob(trx, data);
        const occupancy = await readMachineOccupancy(trx, workCenter);
        const starter = {
          jobOperationId: data.jobOperationId,
          jobOperationBatchId: data.jobOperationBatchId ?? null
        };
        const blocker = blockingOccupant(occupancy, starter);
        // Nothing has been ended yet, so the rollback ends nothing.
        if (blocker) {
          throw new MachineBusy(machineBusyMessage(blocker));
        }
        const press = await recordManualMachinePress(trx, {
          workCenterId: data.workCenterId,
          companyId: data.companyId,
          userId: data.createdBy
        });
        const inserted = await trx
          .insertInto("productionEvent")
          .values({ ...data, startTime: press.pressedAt })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (trackedEntityId) {
          await insertEventActivity(
            trx,
            data,
            inserted.id,
            trackedEntityId,
            unitIndex
          );
        }
        return {
          id: inserted.id,
          endedEventIds: press.endedEventIds,
          endedMachineTime: otherOccupants(occupancy?.occupants ?? [], starter)
            .filter((o) => press.endedEventIds.includes(o.productionEventId))
            .map(({ jobReadableId, employeeName, isSensor }) => ({
              jobReadableId,
              employeeName,
              isSensor
            }))
        };
      });

    await afterStart(deps, data, started.id, source);
    return { data: started, error: null };
  } catch (error) {
    if (error instanceof JobPaused) return pausedResponse();
    if (error instanceof MachineBusy) {
      return {
        data: null,
        error: conflictResponse(error.message).error,
        busy: error.message
      };
    }
    log.error("Failed to start the Machine event", {
      companyId: data.companyId,
      workCenterId: data.workCenterId,
      error
    });
    return { data: null, error };
  }
}
