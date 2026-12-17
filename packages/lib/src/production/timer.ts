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

import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { abilityBlockMessage } from "./ability";
import {
  CONFLICT_CODE,
  endMachineProductionEvent,
  endProductionEvent,
  type EventWriteDeps,
  type ProductionEventType,
  refusedAsPaused,
  startMachineProductionEvent,
  startProductionEvent
} from "./event-writes";
import { floorCheck, maintenanceRefusal, workCenterRefusal } from "./floor";
import { nextJobMessage } from "./next-job";
import { machineBusyMessage } from "./occupancy";
import { JOB_PAUSED_REFUSAL, OUTSIDE_PROCESSING_REFUSAL } from "./shop-floor";
import {
  loadStartGates,
  pauseReasonRequiredFor,
  type StartGates
} from "./start-gates";
import { stepOrderRefusal, stepOrderWarning } from "./step-order";
import { resolveWorkUnit } from "./work-unit-resolve";

export type TimerRefusal = {
  ok: false;
  category: "forbidden" | "notFound" | "rule" | "conflict" | "internal";
  /** What the MES toast says. */
  message: string;
  /** The write's own reason, when it is written for the user (an API reply). */
  reason?: string;
  cause?: unknown;
  /** Warn: the unfinished earlier steps. Send `allowOutOfOrder` to start anyway. */
  outOfOrder?: string[];
};

const refuse = (
  category: TimerRefusal["category"],
  message: string,
  extra: Pick<TimerRefusal, "reason" | "cause"> = {}
): TimerRefusal => ({ ok: false, category, message, ...extra });

const log = getLogger("lib", "timer");

export const PAUSE_REASON_REQUIRED = "Choose why you are pausing";

/** A Pause names a reason of the company's own; when the company requires one, a Pause without it is refused. */
async function pauseReasonRefusal(
  client: SupabaseClient<Database>,
  args: { companyId: string; pauseReasonId?: string }
): Promise<TimerRefusal | null> {
  const { companyId, pauseReasonId } = args;
  if (pauseReasonId) {
    const reason = await client
      .from("pauseReason")
      .select("id")
      .eq("id", pauseReasonId)
      .eq("companyId", companyId)
      .maybeSingle();
    // An unread reason still ends the time: the composite foreign key keeps
    // another company's reason off the event.
    if (reason.error) {
      log.warning("Could not read the pause reason", {
        companyId,
        error: reason.error
      });
      return null;
    }
    return reason.data ? null : refuse("notFound", "Pause reason not found");
  }
  const required = await pauseReasonRequired(client, companyId);
  // Running time must always stop: an unread setting asks for no reason.
  if (required.error) {
    log.warning("Could not read whether a pause reason is required", {
      companyId,
      error: required.error
    });
  }
  return required.data ? refuse("rule", PAUSE_REASON_REQUIRED) : null;
}

/** `pauseReasonRequiredFor` on the company's setting, read here. */
async function pauseReasonRequired(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<{ data: boolean; error: unknown }> {
  const settings = await client
    .from("companySettings")
    .select("requirePauseReason")
    .eq("id", companyId)
    .maybeSingle();
  if (settings.error) return { data: false, error: settings.error };
  return pauseReasonRequiredFor(
    client,
    companyId,
    settings.data?.requirePauseReason === true
  );
}

/** A failed timer write as a refusal: a foreign id, or a timer for another unit. */
function writeRefusal(message: string, error: unknown): TimerRefusal {
  const code = (error as { code?: string } | null)?.code;
  const reason = (error as { message?: string } | null)?.message;
  if (classify(error)?.kind === "notFound")
    return refuse("notFound", message, { reason, cause: error });
  if (code === CONFLICT_CODE)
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
  /** Warn: the operator confirmed starting before earlier steps finished. */
  allowOutOfOrder?: boolean;
};

/**
 * The batch a Start's event is tagged with. A member of a running batch
 * clocks the batch's shared timer, whoever starts it: batch completion closes
 * and costs only the events tagged with its batch.
 */
export function batchTagFor(
  batchStatus: string | null | undefined,
  jobOperationBatchId: string | null | undefined
): string | undefined {
  const running = batchStatus === "Active" || batchStatus === "Completing";
  return running ? (jobOperationBatchId ?? undefined) : undefined;
}

/**
 * The refusal the read gates give a Start, in the order a Start checks them,
 * or null. Another job's machine time holds back only a Machine press.
 */
export function startGateRefusal(args: {
  gates: StartGates;
  wrongWorkCenter: string | null;
  stepOrderError: unknown;
  machine: boolean;
}): TimerRefusal | null {
  const { gates } = args;
  if (gates.jobPaused) return refuse("rule", JOB_PAUSED_REFUSAL);
  if (args.wrongWorkCenter) return refuse("rule", args.wrongWorkCenter);
  if (gates.maintenance) {
    return refuse("rule", maintenanceRefusal(gates.maintenance));
  }
  const abilityRefusal = abilityBlockMessage(gates.ability);
  if (abilityRefusal) return refuse("rule", abilityRefusal);
  if (gates.nextJob) return refuse("rule", nextJobMessage(gates.nextJob));
  if (args.stepOrderError) {
    return refuse(
      "internal",
      "Could not check this operation's earlier steps",
      { cause: args.stepOrderError }
    );
  }
  if (gates.stepOrder?.policy === "Block") {
    return refuse("rule", stepOrderRefusal(gates.stepOrder.steps));
  }
  if (args.machine && gates.machineBusy) {
    return refuse("conflict", machineBusyMessage(gates.machineBusy));
  }
  return null;
}

/**
 * Starts a timer: the checks a shop-floor Start runs, in order, then the
 * write. Refused before anything is written for a Machine press without
 * `production.jobs` Create, Outside Processing, an
 * operation not on the floor, a paused job, a work center that does not run the
 * operation's process, a work center blocked for maintenance, a missing
 * required ability (Block policy), an operator who must take the work
 * center's next job, an operation whose earlier steps are not finished
 * (step order Block) or could not be read, a work center set to one job at
 * a time that another job's machine time holds, a unit the operation cannot
 * run, and last, under step order Warn, unfinished earlier steps unless
 * `allowOutOfOrder`.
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
      "operationType, status, jobId, jobOperationBatchId, workCenterId, processId"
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
  // in front of it. A job off the floor reads nothing else; then independent
  // reads, refused in this order.
  const floor = await floorCheck(serviceRole, {
    companyId,
    jobId: operation.data.jobId,
    jobOperationBatchId: operation.data.jobOperationBatchId
  });
  if (floor.refusal) return refuse("rule", floor.refusal);
  const [wrongWorkCenter, { gates, stepOrderError }] = await Promise.all([
    workCenterId
      ? workCenterRefusal(serviceRole, {
          companyId,
          workCenterId,
          operation: operation.data
        })
      : null,
    loadStartGates(serviceRole, {
      companyId,
      employeeId,
      operation: { id: jobOperationId, ...operation.data },
      workCenterId: workCenterId ?? null,
      jobStatus: floor.jobStatus,
      permitted: deps.permitted
    })
  ]);
  const gateRefusal = startGateRefusal({
    gates,
    wrongWorkCenter,
    stepOrderError,
    machine: !!machineWorkCenterId
  });
  if (gateRefusal) return gateRefusal;
  const outOfOrder = gates.stepOrder;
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
  // The last check before any write, so confirming it leads to no other
  // refusal; only losing the machine to a concurrent Start still can.
  if (outOfOrder?.policy === "Warn" && !input.allowOutOfOrder) {
    return {
      ...refuse("rule", stepOrderRefusal(outOfOrder.steps)),
      outOfOrder: outOfOrder.steps
    };
  }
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

  const event = {
    jobOperationId,
    type,
    workCenterId,
    jobOperationBatchId: batchTagFor(
      floor.batchStatus,
      operation.data.jobOperationBatchId
    ),
    startTime: datetime.timestamp(),
    employeeId,
    companyId,
    createdBy: employeeId
  };
  // Kept apart: a union of the two results drops the Machine one's fields
  // (subtype reduction), so its own fields are read from `machineStart`.
  const machineStart = machineWorkCenterId
    ? await startMachineProductionEvent(
        deps,
        { ...event, workCenterId: machineWorkCenterId },
        unitId,
        unitAt
      )
    : null;
  const startEvent =
    machineStart ??
    // The caller's own time: its owner is `employeeId`, never an input,
    // so no page grant is asked of the operator, and a console operator's
    // time does not hang on the terminal account's grants.
    (await startProductionEvent(
      { ...deps, client: serviceRole },
      event,
      unitId,
      unitAt
    ));

  if (startEvent.error) {
    if (machineStart?.busy) return refuse("conflict", machineStart.busy);
    // A pause committed after the gates read the job.
    if (refusedAsPaused(startEvent.error)) {
      return refuse("rule", JOB_PAUSED_REFUSAL);
    }
    // The ended timers stay ended: they are not in the Start's transaction.
    return writeRefusal(
      endedOthers
        ? "Your other timer was stopped, but this one failed to start"
        : "Failed to start event",
      startEvent.error
    );
  }
  if (machineStart?.data) {
    await deps.postEnded(machineStart.data.endedEventIds);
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
    dropped,
    /** The other jobs' machine time this Machine start stopped. */
    endedMachineTime: machineStart?.data?.endedMachineTime ?? [],
    /** Warn: started before earlier steps finished. */
    warning: outOfOrder ? stepOrderWarning(outOfOrder.steps) : null
  };
}

/**
 * The type an auto-start clocks: the first the operation plans (Setup, then
 * Labor, then Machine; Labor when none is planned). Null, starting nothing,
 * while the company has it off, for a batch member (the batch owns its
 * timer), a Done or Canceled operation, or once anyone has clocked time on it.
 */
export function autoStartType(args: {
  enabled: boolean;
  operation: {
    status: string | null;
    jobOperationBatchId: string | null;
    setupTime: number;
    laborTime: number;
    machineTime: number;
  };
  clocked: boolean;
}): ProductionEventType | null {
  const { status, jobOperationBatchId, setupTime, laborTime, machineTime } =
    args.operation;
  if (
    !args.enabled ||
    jobOperationBatchId ||
    status === "Done" ||
    status === "Canceled" ||
    args.clocked
  ) {
    return null;
  }
  if (setupTime > 0) return "Setup";
  if (laborTime > 0) return "Labor";
  if (machineTime > 0) return "Machine";
  return "Labor";
}

/**
 * Starts the operator's timer the first time an operation is opened, so
 * nobody has to remember to press Start. Only while the company has it on
 * (`autoStartOperationTimer`); the caller decides which opens count (the MES:
 * console terminals only). Does nothing once anyone has clocked
 * time on the operation, once it is Done or Canceled, or for a batch member
 * (the batch owns its timer).
 * The type is the first the operation plans: Setup, then Labor, then Machine;
 * Labor when none is planned. Every Start check still runs.
 * Never starts an operation out of step order (Warn or Block).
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
  const [settings, operation, clocked] = await Promise.all([
    serviceRole
      .from("companySettings")
      .select("autoStartOperationTimer")
      .eq("id", companyId)
      .maybeSingle(),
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
  if (settings.error || operation.error || clocked.error) {
    return refuse("internal", "Failed to start event", {
      cause: settings.error ?? operation.error ?? clocked.error
    });
  }
  if (!operation.data) return refuse("notFound", "Job operation not found");
  const type = autoStartType({
    enabled: settings.data?.autoStartOperationTimer === true,
    operation: operation.data,
    clocked: clocked.data.length > 0
  });
  if (!type) return { ok: true as const, started: false as const };
  const started = await startOperationTimer(deps, { ...input, type });
  return started.ok ? { ...started, started: true as const, type } : started;
}

/** Why an End is refused on the event as read, or null. */
export function endRefusal(
  event: {
    type: string | null;
    endTime: string | null;
    employeeId: string | null;
  },
  userId: string
): TimerRefusal | null {
  // A repeated End must not end it again, nor end a newer event through the
  // press.
  if (event.endTime) return refuse("conflict", "This event has already ended");
  // Setup and Labor are a person's time; Machine time is the machine's.
  if (event.type !== "Machine" && event.employeeId !== userId) {
    return refuse("forbidden", "This timer belongs to another operator");
  }
  return null;
}

/**
 * Ends a running timer on the event's own work center and type. A Setup or
 * Labor event ends only for the operator it belongs to, as the service role,
 * so whoever may start their own time may always stop it. A Machine End is a
 * press (`production.jobs` Edit), by anyone: it ends every open Machine event
 * on the work center. Never blocked by the floor rule: time already running
 * must always stop. Refused without a pause reason when the company requires
 * one; the reason and note are written on this event only.
 */
export async function endOperationTimer(
  deps: TimerDeps,
  input: {
    companyId: string;
    userId: string;
    eventId: string;
    /** Why the timer is paused: one of the company's pause reasons. */
    pauseReasonId?: string;
    notes?: string;
  }
) {
  const { client, serviceRole } = deps;
  const { companyId, userId, eventId } = input;
  const pauseReasonId = input.pauseReasonId || undefined;
  const notes = input.notes?.trim() || undefined;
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
  const notYours = endRefusal(event.data, userId);
  if (notYours) return notYours;
  const noReason = await pauseReasonRefusal(serviceRole, {
    companyId,
    pauseReasonId
  });
  if (noReason) return noReason;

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
        userId,
        pauseReasonId,
        notes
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
      companyId,
      pauseReasonId,
      notes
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
