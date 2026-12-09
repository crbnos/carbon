// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A shop-floor timer Start and End: one body for the MES buttons
// (`apps/mes/app/services/production-event.server.ts`) and the ERP's API and
// MCP tools (`production_startOperationTimer`, `production_endOperationTimer`).
// The functions take clients and plain input, return a result, and never read
// a request or write a flash. The caller posts what an End ended.
//
// Not named `.server`: MES service files sit in the client graph (components
// import their types), and a `.server` specifier fails the React Router build.

import type { PageGate } from "@carbon/database/access";
import { datetime } from "@carbon/utils/datetime";
import { abilityBlockRefusal } from "./ability";
import {
  endMachineProductionEvent,
  endProductionEvent,
  type EventWriteDeps,
  type ProductionEventType,
  startMachineProductionEvent,
  startProductionEvent
} from "./event-writes";
import {
  floorCheck,
  maintenanceBlock,
  maintenanceRefusal,
  workCenterRefusal
} from "./floor";
import { OUTSIDE_PROCESSING_REFUSAL } from "./shop-floor";
import { resolveWorkUnit } from "./work-unit-resolve";

export type TimerRefusal = {
  ok: false;
  category: "forbidden" | "notFound" | "rule" | "conflict" | "internal";
  /** What the MES toast says. */
  message: string;
  /** The write's own reason, when it is written for the user (an API reply). */
  reason?: string;
  cause?: unknown;
};

const refuse = (
  category: TimerRefusal["category"],
  message: string,
  extra: Pick<TimerRefusal, "reason" | "cause"> = {}
): TimerRefusal => ({ ok: false, category, message, ...extra });

/** A failed timer write as a refusal: a foreign id, or a timer for another unit. */
function writeRefusal(message: string, error: unknown): TimerRefusal {
  const code = (error as { code?: string } | null)?.code;
  const reason = (error as { message?: string } | null)?.message;
  if (code === "PGRST116")
    return refuse("notFound", message, { reason, cause: error });
  if (code === "PGRST409")
    return refuse("conflict", message, { reason, cause: error });
  return refuse("internal", message, { cause: error });
}

/**
 * `client` is the caller (RLS applies); `serviceRole` reads the gates and
 * writes the caller's own Setup and Labor time, whose owner is the caller by
 * construction: the caller's entry point decides who may clock time.
 */
export type TimerDeps = EventWriteDeps & {
  /** Whether the caller holds a gate (a Machine press). */
  permitted: (gate: PageGate) => boolean | Promise<boolean>;
  /** Numbers a unit on its first touch (`numberUnitOnFirstTouch`). */
  numberUnit: (args: {
    trackedEntityId: string;
    jobOperationId: string;
    companyId: string;
  }) => Promise<unknown>;
  /** Posts the events a Start or End ended (their cost to WIP). */
  postEnded: (ids: string[]) => Promise<unknown>;
};

export type StartTimerInput = {
  companyId: string;
  /** Whose time it is: always the signed-in caller, never an input field. */
  employeeId: string;
  jobOperationId: string;
  type: ProductionEventType;
  /** Defaults to the operation's; another must run the operation's process. */
  workCenterId?: string;
  /** The unit the screen held; dropped when it is not open here. */
  trackedEntityId?: string;
  /** Assembly screen: the unit-axis place, when no serial unit is named. */
  unitIndex?: number;
  /** Assembly screen: end the caller's other open types on the operation first. */
  exclusive?: boolean;
};

/**
 * Starts a timer: the checks a shop-floor Start runs, in order, then the
 * write. Refused before anything is written for a Machine press without
 * `production.jobs` Create, Outside Processing, an
 * operation not on the floor, a work center that does not run the
 * operation's process, a work center blocked for maintenance, a missing
 * required ability (Block policy) or a unit the operation cannot run.
 */
export async function startOperationTimer(
  deps: TimerDeps,
  input: StartTimerInput
) {
  const { serviceRole } = deps;
  const { companyId, employeeId, jobOperationId, type } = input;

  const operation = await serviceRole
    .from("jobOperation")
    .select(
      "operationType, jobId, jobOperationBatchId, workCenterId, processId"
    )
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (operation.error) {
    return refuse("internal", "Failed to start event", {
      cause: operation.error
    });
  }
  if (!operation.data) return refuse("notFound", "Job operation not found");
  const workCenterId =
    input.workCenterId ?? operation.data.workCenterId ?? undefined;

  // A Machine press writes over Kysely, which skips RLS, so the permission RLS
  // would check is checked here, before anything is written.
  const machineWorkCenterId = type === "Machine" ? workCenterId : undefined;
  if (
    machineWorkCenterId &&
    !(await deps.permitted({ "production.jobs": "Create" }))
  ) {
    return refuse(
      "forbidden",
      "You do not have permission to start machine time"
    );
  }
  if (operation.data.operationType === "Outside Processing") {
    return refuse("rule", OUTSIDE_PROCESSING_REFUSAL);
  }

  // The screens disable Start where these refuse; an API Start has no screen
  // in front of it. Independent reads, refused in this order.
  const [floor, wrongWorkCenter, blocked, abilityRefusal] = await Promise.all([
    floorCheck(serviceRole, {
      companyId,
      jobId: operation.data.jobId,
      jobOperationBatchId: operation.data.jobOperationBatchId
    }),
    workCenterId
      ? workCenterRefusal(serviceRole, {
          companyId,
          workCenterId,
          operation: operation.data
        })
      : null,
    workCenterId
      ? maintenanceBlock(serviceRole, { companyId, workCenterId })
      : null,
    abilityBlockRefusal(serviceRole, {
      operationId: jobOperationId,
      employeeId,
      companyId
    })
  ]);
  if (floor.refusal) return refuse("rule", floor.refusal);
  if (wrongWorkCenter) return refuse("rule", wrongWorkCenter);
  if (blocked) return refuse("rule", maintenanceRefusal(blocked));
  if (abilityRefusal) return refuse("rule", abilityRefusal);

  // A timer names a unit only when the screen held one open here. With
  // none, or one done here, a first operation runs on the next open unit
  // and a later operation names none.
  const work = await resolveWorkUnit({
    client: serviceRole,
    companyId,
    operationId: jobOperationId,
    requestedUnitId: input.trackedEntityId,
    mode: "optional"
  });
  if (work.kind === "refuse") return refuse("rule", work.message);
  // Not serial: a batch lot passes through (`lotId`).
  const unitId = work.kind === "unit" ? work.unitId : work.lotId;
  const unitAt = work.kind === "unit" ? work.unitIndex : input.unitIndex;
  // The unit the screen named is not open here: say what the timer runs on.
  const dropped = !!input.trackedEntityId && unitId !== input.trackedEntityId;

  // Single-phase (assembly) clocking: end any other open work type for this
  // operator on this operation before starting, so Setup and Labor can never
  // run simultaneously. One statement; each ended event is posted so its cost
  // still books. The service role writes it: ending an event needs Edit, and
  // a caller with only Create would end nothing and run two timers.
  let endedOthers = false;
  if (input.exclusive) {
    const ended = await serviceRole
      .from("productionEvent")
      .update({ endTime: datetime.timestamp(), updatedBy: employeeId })
      .eq("jobOperationId", jobOperationId)
      .eq("employeeId", employeeId)
      .eq("companyId", companyId)
      .neq("type", type)
      .is("endTime", null)
      .select("id");
    if (ended.error) {
      return refuse("internal", "Failed to end the other running timers", {
        cause: ended.error
      });
    }
    if (ended.data.length > 0) {
      endedOthers = true;
      await deps.postEnded(ended.data.map((row) => row.id));
    }
  }

  // A member of a running batch clocks the batch's shared timer, whoever starts it.
  const inRunningBatch =
    floor.batchStatus === "Active" || floor.batchStatus === "Completing";
  const event = {
    jobOperationId,
    type,
    workCenterId,
    jobOperationBatchId: inRunningBatch
      ? (operation.data.jobOperationBatchId ?? undefined)
      : undefined,
    startTime: datetime.timestamp(),
    employeeId,
    companyId,
    createdBy: employeeId
  };
  const startEvent = machineWorkCenterId
    ? await startMachineProductionEvent(
        deps,
        { ...event, workCenterId: machineWorkCenterId },
        unitId,
        unitAt
      )
    : // The caller's own time: its owner is `employeeId`, never an input,
      // so no page grant is asked of the operator, and a console operator's
      // time does not hang on the terminal account's grants.
      await startProductionEvent(
        { ...deps, client: serviceRole },
        event,
        unitId,
        unitAt
      );

  if (startEvent.error) {
    // The ended timers stay ended: they are not in the Start's transaction.
    return writeRefusal(
      endedOthers
        ? "Your other timer was stopped, but this one failed to start"
        : "Failed to start event",
      startEvent.error
    );
  }
  if (startEvent.data && "endedEventIds" in startEvent.data) {
    await deps.postEnded(startEvent.data.endedEventIds);
  }

  if (unitId) {
    await deps.numberUnit({
      trackedEntityId: unitId,
      jobOperationId,
      companyId
    });
  }

  const started = startEvent.data;
  const eventId = Array.isArray(started) ? started[0]?.id : started?.id;
  return {
    ok: true as const,
    /** The write's own result, as the MES route returns it. */
    event: started,
    eventId: eventId ?? null,
    unitId: unitId ?? null,
    dropped
  };
}

/**
 * Starts the operator's timer the first time an operation is opened, so
 * nobody has to remember to press Start. Does nothing once anyone has clocked
 * time on the operation, once it is Done or Canceled, or for a batch member
 * (the batch owns its timer).
 * The type is the first the operation plans: Setup, then Labor, then Machine;
 * Labor when none is planned. Every Start check still runs.
 *
 * Two operators opening a fresh operation together each start their own
 * timer, as two Start presses would; one operator's repeat is absorbed by the
 * open-event unique index.
 */
export async function autoStartOperationTimer(
  deps: TimerDeps,
  input: { companyId: string; employeeId: string; jobOperationId: string }
) {
  const { serviceRole } = deps;
  const { companyId, jobOperationId } = input;
  const [operation, clocked] = await Promise.all([
    serviceRole
      .from("jobOperation")
      .select("status, setupTime, laborTime, machineTime, jobOperationBatchId")
      .eq("id", jobOperationId)
      .eq("companyId", companyId)
      .maybeSingle(),
    serviceRole
      .from("productionEvent")
      .select("id")
      .eq("jobOperationId", jobOperationId)
      .eq("companyId", companyId)
      .limit(1)
  ]);
  if (operation.error || clocked.error) {
    return refuse("internal", "Failed to start event", {
      cause: operation.error ?? clocked.error
    });
  }
  if (!operation.data) return refuse("notFound", "Job operation not found");
  const { status, jobOperationBatchId } = operation.data;
  if (
    jobOperationBatchId ||
    status === "Done" ||
    status === "Canceled" ||
    clocked.data.length > 0
  ) {
    return { ok: true as const, started: false as const };
  }

  const { setupTime, laborTime, machineTime } = operation.data;
  const type: ProductionEventType =
    setupTime > 0
      ? "Setup"
      : laborTime > 0
        ? "Labor"
        : machineTime > 0
          ? "Machine"
          : "Labor";
  const started = await startOperationTimer(deps, { ...input, type });
  return started.ok ? { ...started, started: true as const, type } : started;
}

/**
 * Ends a running timer on the event's own work center and type. A Setup or
 * Labor event ends only for the operator it belongs to, as the service role,
 * so whoever may start their own time may always stop it. A Machine End is a
 * press (`production.jobs` Edit), by anyone: it ends every open Machine event
 * on the work center. Never blocked by the floor rule: time already running
 * must always stop.
 */
export async function endOperationTimer(
  deps: TimerDeps,
  input: { companyId: string; userId: string; eventId: string }
) {
  const { client, serviceRole } = deps;
  const { companyId, userId, eventId } = input;
  const event = await serviceRole
    .from("productionEvent")
    .select("workCenterId, type, endTime, employeeId")
    .eq("id", eventId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (event.error) {
    return refuse("internal", "Failed to end event", { cause: event.error });
  }
  if (!event.data) {
    return refuse("notFound", "Failed to end event", {
      reason: "Production event not found"
    });
  }
  const { type } = event.data;
  // A repeated End must not end it again, nor end a newer event through the
  // press.
  if (event.data.endTime) {
    return refuse("conflict", "This event has already ended");
  }
  // Setup and Labor are a person's time; Machine time is the machine's.
  if (type !== "Machine" && event.data.employeeId !== userId) {
    return refuse("forbidden", "This timer belongs to another operator");
  }

  if (type === "Machine" && event.data.workCenterId) {
    if (!(await deps.permitted({ "production.jobs": "Edit" }))) {
      return refuse(
        "forbidden",
        "You do not have permission to end machine time"
      );
    }
    let press: Awaited<ReturnType<typeof endMachineProductionEvent>>;
    try {
      press = await endMachineProductionEvent(deps.db(), {
        id: eventId,
        workCenterId: event.data.workCenterId,
        companyId,
        userId
      });
    } catch (error) {
      return refuse("internal", "Failed to end event", { cause: error });
    }
    if (!press) return refuse("conflict", "This event has already ended");
    // The press ended this event with every other one on the work center.
    await deps.postEnded(press.endedEventIds);
    const ended = await client
      .from("productionEvent")
      .select("*")
      .eq("id", eventId)
      .eq("companyId", companyId);
    return {
      ok: true as const,
      event: ended.data,
      type,
      endedEventIds: press.endedEventIds
    };
  }

  // A Machine event with no work center ends through RLS: no press, no gate.
  const endEvent = await endProductionEvent(
    type === "Machine" ? client : serviceRole,
    {
      id: eventId,
      endTime: datetime.timestamp(),
      employeeId: userId,
      companyId
    }
  );
  if (endEvent.error) {
    return refuse("internal", "Failed to end event", { cause: endEvent.error });
  }
  const ended = endEvent.data?.[0];
  if (!ended) {
    // Open when read, but the update matched nothing: another End won the
    // race, or RLS refused the update.
    return refuse(
      "conflict",
      "This event has already ended, or you cannot end it"
    );
  }
  // Batch timers post cost at batch completion, when the aggregate event is
  // sliced per member (batch-operations). The caller's `postEnded` skips a
  // batch event, so posting here never double-books its cost.
  await deps.postEnded([ended.id]);
  return {
    ok: true as const,
    event: endEvent.data,
    type,
    endedEventIds: [ended.id]
  };
}

/** How long a screen waits for an answer, plus slack for the request. */
const IDLE_ANSWER_WINDOW_SECONDS = 120;

/**
 * Ends the operator's own running Setup and Labor time after an operation
 * screen asked "Are you still working?" and nobody answered. Works only while
 * the company's idle check is on (`operationIdleTimeoutMinutes`).
 *
 * The time ends when the operator was last active, not when the question went
 * unanswered: `idleSeconds` is how long the screen saw no input, capped at the
 * company's timeout plus the answer window, so a screen can never take back
 * more than that. A
 * duration, not a timestamp, so the screen's clock does not matter. An event
 * that started inside the idle window ends at its own start.
 *
 * Machine time is the machine's and keeps running. One statement, guarded by
 * `endTime IS NULL`: a retry, or a Pause pressed at the same moment, ends
 * nothing twice.
 */
export async function endIdleOperationTimers(
  deps: Pick<TimerDeps, "serviceRole" | "db" | "postEnded">,
  input: { companyId: string; userId: string; idleSeconds: number }
) {
  const { companyId, userId } = input;
  const settings = await deps.serviceRole
    .from("companySettings")
    .select("operationIdleTimeoutMinutes")
    .eq("id", companyId)
    .maybeSingle();
  if (settings.error) {
    return refuse("internal", "Failed to end idle time", {
      cause: settings.error
    });
  }
  const timeoutMinutes = settings.data?.operationIdleTimeoutMinutes;
  if (!timeoutMinutes) {
    return refuse("rule", "The idle check is turned off");
  }

  const maxIdleSeconds = timeoutMinutes * 60 + IDLE_ANSWER_WINDOW_SECONDS;
  const idleMs =
    Math.min(Math.max(input.idleSeconds, 0), maxIdleSeconds) * 1000;
  const endTime = new Date(Date.now() - idleMs).toISOString();

  let ended: { id: string }[];
  try {
    ended = await deps
      .db()
      .updateTable("productionEvent")
      .set((eb) => ({
        endTime: eb.fn<string>("greatest", [
          eb.ref("startTime"),
          eb.val(endTime)
        ]),
        updatedBy: userId
      }))
      .where("companyId", "=", companyId)
      .where("employeeId", "=", userId)
      .where("endTime", "is", null)
      .where("type", "in", ["Setup", "Labor"])
      .returning("id")
      .execute();
  } catch (error) {
    return refuse("internal", "Failed to end idle time", { cause: error });
  }

  const endedEventIds = ended.map((e) => e.id);
  await deps.postEnded(endedEventIds);
  return { ok: true as const, endedEventIds };
}

/**
 * Stamps that the operator touched an MES screen while their timer ran. The
 * idle sweep (`idle-timers` job) reads it to end the time of an operator who
 * walked away from a screen that can no longer ask (closed, asleep, or on
 * another page). One upsert per operator: repeating it only moves the stamp.
 */
export async function recordOperatorActivity(
  deps: Pick<TimerDeps, "db">,
  input: { companyId: string; employeeId: string }
) {
  const lastActiveAt = new Date().toISOString();
  await deps
    .db()
    .insertInto("operatorActivity")
    .values({ ...input, lastActiveAt })
    .onConflict((oc) =>
      oc.columns(["companyId", "employeeId"]).doUpdateSet({ lastActiveAt })
    )
    .execute();
}
