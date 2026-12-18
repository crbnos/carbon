// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shop-floor Start gates, read once: the operation screens pass the rows
// their loaders already hold; `startOperationTimer` and `startOperationByScan`
// refuse on the same result.

import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import { asStepOrderPolicy } from "@carbon/database/step-order-policy";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type AbilityShortfall, getAbilityShortfall } from "./ability";
import {
  type MaintenanceBlock,
  machineOccupantFor,
  maintenanceBlock
} from "./floor";
import { type NextJobBlock, nextJobBlockFor } from "./next-job";
import type { MachineOccupant } from "./occupancy";
import { type StepOrderShortfall, stepOrderShortfallFor } from "./step-order";

const log = getLogger("lib", "start-gates");

type Client = SupabaseClient<Database>;

/** What stands between the operator and a timer. */
export type StartGates = {
  /** A required ability the operator lacks; under Block no production work. */
  ability: AbilityShortfall | null;
  /** The maintenance block on the work center. */
  maintenance: MaintenanceBlock | null;
  /** Earlier steps not finished; under Block Start is refused. */
  stepOrder: StepOrderShortfall | null;
  /** Not the work center's next job (`requireNextJob`). */
  nextJob: NextJobBlock | null;
  /** Another job's machine time on a one-job work center; refuses a Machine Start. */
  machineBusy: MachineOccupant | null;
  /** The job is Paused: on hold, so no Start. A batched operation follows its batch. */
  jobPaused: boolean;
  /** A Pause asks for a reason first (`pauseReasonRequiredFor`). */
  requirePauseReason: boolean;
};

/** The `companySettings` columns the gates read; null when the row could not be read. */
export type StartGateSettings = {
  stepOrderPolicy: string | null;
  requireNextJob: boolean | null;
  requirePauseReason: boolean | null;
};

export type StartGatesInput = {
  companyId: string;
  /** The operator, for the ability gate. */
  employeeId: string;
  operation: {
    id: string;
    status: string | null;
    /** The planned work center: the next-job gate's queue. */
    workCenterId: string | null;
    jobOperationBatchId: string | null;
  };
  /** The work center the timer runs on, for maintenance and machine time; defaults to the planned one. */
  workCenterId?: string | null;
  /** The operation's job status, as the caller read it; null when it could not be read. */
  jobStatus: string | null;
  /** The operation has a production event; pass true when that read failed, so neither time gate applies. Read here when omitted. */
  hasTime?: boolean;
  /** The same for its batch; read here only when the next-job gate needs it. */
  batchHasTime?: boolean;
  /** Read here when omitted. */
  settings?: StartGateSettings | null;
  /** `workCentersWithBlockingStatus`; read here when omitted. */
  workCenter?: {
    isBlocked: boolean | null;
    blockingDispatchReadableId: string | null;
  } | null;
  permitted: (gate: PageGate) => boolean | Promise<boolean>;
};

/**
 * Every gate, failing open on a failed read, and whether the Start's work
 * center runs one job at a time. Unread settings turn the gates off;
 * `stepOrderError` is a failed time or predecessors read under step order,
 * which the server Starts refuse on.
 */
export async function loadStartGates(
  client: Client,
  input: StartGatesInput
): Promise<{
  gates: StartGates;
  oneJobAtATime: boolean;
  stepOrderError: unknown;
}> {
  const { companyId, operation } = input;
  const plannedId = operation.workCenterId;
  const startId =
    input.workCenterId === undefined ? plannedId : input.workCenterId;

  const settingsRead =
    input.settings !== undefined
      ? Promise.resolve({ data: input.settings })
      : readStartGateSettings(client, companyId);
  const timeRead =
    input.hasTime !== undefined
      ? Promise.resolve({ hasTime: input.hasTime, error: null })
      : readHasTime(client, { companyId, operationId: operation.id });
  const plannedRead = plannedId
    ? readWorkCenter(client, { companyId, workCenterId: plannedId })
    : Promise.resolve(null);
  const startRead =
    startId === plannedId
      ? plannedRead
      : startId
        ? readWorkCenter(client, { companyId, workCenterId: startId })
        : Promise.resolve(null);

  const [ability, maintenance, stepOrder, nextJob, occupant, pauseReason] =
    await Promise.all([
      getAbilityShortfall(client, {
        operationId: operation.id,
        employeeId: input.employeeId,
        companyId
      }),
      input.workCenter !== undefined
        ? input.workCenter?.isBlocked
          ? {
              dispatchReadableId: input.workCenter.blockingDispatchReadableId
            }
          : null
        : startId
          ? maintenanceBlock(client, { companyId, workCenterId: startId })
          : null,
      Promise.all([settingsRead, timeRead]).then(([settings, time]) =>
        stepOrderShortfallFor(client, {
          companyId,
          operationId: operation.id,
          policy: asStepOrderPolicy(settings.data?.stepOrderPolicy),
          clocked: time.hasTime,
          clockedError: time.error
        })
      ),
      Promise.all([settingsRead, timeRead, plannedRead]).then(
        ([settings, time, workCenter]) =>
          nextJobBlockFor(client, input.permitted, {
            companyId,
            requireNextJob: settings.data?.requireNextJob === true,
            operation,
            hasTime: time.hasTime || !!time.error,
            batchHasTime: input.batchHasTime,
            workCenter
          })
      ),
      startRead.then((workCenter) =>
        startId && workCenter?.oneJobAtATime
          ? machineOccupantFor(client, {
              companyId,
              workCenterId: startId,
              jobOperationId: operation.id,
              jobOperationBatchId: operation.jobOperationBatchId
            })
          : null
      ),
      settingsRead.then((settings) =>
        pauseReasonRequiredFor(
          client,
          companyId,
          settings.data?.requirePauseReason === true
        )
      )
    ]);

  return {
    gates: {
      ability,
      maintenance,
      stepOrder: stepOrder.shortfall,
      nextJob,
      machineBusy: occupant,
      jobPaused: !operation.jobOperationBatchId && input.jobStatus === "Paused",
      requirePauseReason: pauseReason.data
    },
    oneJobAtATime: (await startRead)?.oneJobAtATime ?? false,
    stepOrderError: stepOrder.error
  };
}

async function readStartGateSettings(client: Client, companyId: string) {
  const settings = await client
    .from("companySettings")
    .select("stepOrderPolicy, requireNextJob, requirePauseReason")
    .eq("id", companyId)
    .maybeSingle();
  // Unread settings turn the gates off, as on the screens: a Start never
  // waits on a setting.
  if (settings.error) {
    log.warning("Could not read the start gate settings", {
      companyId,
      error: settings.error
    });
    return { data: null };
  }
  return { data: settings.data };
}

/** Whether the operation has any production event. */
async function readHasTime(
  client: Client,
  args: { companyId: string; operationId: string }
) {
  const events = await client
    .from("productionEvent")
    .select("id")
    .eq("jobOperationId", args.operationId)
    .eq("companyId", args.companyId)
    .limit(1);
  return {
    hasTime: (events.data ?? []).length > 0,
    error: events.error
  };
}

/** One read for the next-job gate and the one-job rule; null when it failed. */
async function readWorkCenter(
  client: Client,
  args: { companyId: string; workCenterId: string }
) {
  const workCenter = await client
    .from("workCenter")
    .select("name, locationId, oneJobAtATime")
    .eq("id", args.workCenterId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (workCenter.error) {
    log.warning("Could not read the operation's work center", {
      ...args,
      error: workCenter.error
    });
    return null;
  }
  return workCenter.data;
}

/**
 * A Pause needs a reason when the company requires one and has at least one
 * to pick: with none, the setting would block every Pause.
 */
export async function pauseReasonRequiredFor(
  client: Client,
  companyId: string,
  requirePauseReason: boolean
): Promise<{ data: boolean; error: unknown }> {
  if (!requirePauseReason) return { data: false, error: null };
  const reasons = await anyPauseReason(client, companyId);
  if (reasons.error) return { data: false, error: reasons.error };
  return { data: (reasons.data ?? []).length > 0, error: null };
}

function anyPauseReason(client: Client, companyId: string) {
  return client
    .from("pauseReason")
    .select("id")
    .eq("companyId", companyId)
    .limit(1);
}
