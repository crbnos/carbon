// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A timer Start or End from an operation screen (`x+/event.tsx`). The route
// authenticates and passes its clients in. The checks and the writes are
// `startOperationTimer` / `endOperationTimer` (@carbon/lib), which the ERP's
// API and MCP tools run too; this file parses the form and flashes the result.

import { error, success } from "@carbon/auth";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { endOperatorIdleTime } from "@carbon/database/idle-time";
import { validationError, validator } from "@carbon/form";
import { endedMachineTimeNotice } from "@carbon/lib/production/occupancy";
import {
  autoStartOperationTimer,
  endOperationTimer,
  startOperationTimer,
  type TimerDeps,
  type TimerRefusal
} from "@carbon/lib/production/timer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import {
  type OutOfOrderRefusal,
  productionEventValidator
} from "#/services/models";
import { postEndedProductionEvents } from "#/services/operations.service";
import type { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";

export type ProductionEventDeps = {
  /** The operator's client. */
  client: SupabaseClient<Database>;
  serviceRole: SupabaseClient<Database>;
  db: () => Kysely<KyselyDatabase>;
  /** Whether the operator holds a gate (the next-job bypass). */
  permitted: (gate: PageGate) => boolean | Promise<boolean>;
  /** Numbers a unit on its first touch (`assignSerialNumberOnFirstTouch`). */
  numberUnit: typeof assignSerialNumberOnFirstTouch;
};

function timerDeps(
  deps: ProductionEventDeps,
  { companyId, userId }: { companyId: string; userId: string }
): TimerDeps {
  return {
    ...deps,
    // As the system: a timer's cost is a side effect of the timer.
    postEnded: (ids) =>
      postEndedProductionEvents(deps.serviceRole, { companyId, userId, ids })
  };
}

/**
 * The first open of an operation by an operator pinned in at a console
 * terminal starts their timer (`autoStartOperationTimer`); the terminal's own
 * account never clocks time. Quiet when nothing starts, or a Start check
 * refuses: the operator can still press Start and see why.
 */
export async function autoStartTimerAction(
  deps: ProductionEventDeps,
  {
    request,
    companyId,
    userId,
    consoleOperator,
    jobOperationId
  }: {
    request: Request;
    companyId: string;
    userId: string;
    /** `userId` is an operator pinned in at a console terminal. */
    consoleOperator: boolean;
    jobOperationId: string;
  }
) {
  if (!consoleOperator) return data({ started: false });
  const started = await autoStartOperationTimer(
    timerDeps(deps, { companyId, userId }),
    { companyId, employeeId: userId, jobOperationId }
  );
  if (!started.ok || !started.started) return data({ started: false });
  return data(
    { started: true },
    await flash(
      request,
      success(`Started ${started.type.toLowerCase()} automatically`)
    )
  );
}

/**
 * The operator did not answer "Are you still working?", or said no
 * (`IdleTimerCheck`): end their own Setup and Labor time when they were last
 * seen (`endOperatorIdleTime`). The screen sends nothing to trust: the time
 * comes from the server's own record of their activity. Repeating it ends
 * nothing more.
 */
export async function idleStopTimerAction(
  deps: Pick<ProductionEventDeps, "serviceRole" | "db">,
  {
    request,
    companyId,
    userId
  }: { request: Request; companyId: string; userId: string }
) {
  let ended: { id: string }[];
  try {
    ended = await endOperatorIdleTime(deps.db(), {
      companyId,
      employeeId: userId
    });
  } catch (cause) {
    return data(
      { ended: 0 },
      await flash(request, error(cause, "Failed to stop your timer"))
    );
  }
  if (ended.length === 0) return data({ ended: 0 });
  // As the system, as `timerDeps` does: a timer's cost is a side effect of
  // the timer. Batch time posts when the batch completes: this skips it.
  await postEndedProductionEvents(deps.serviceRole, {
    companyId,
    userId,
    ids: ended.map((e) => e.id)
  });
  return data(
    { ended: ended.length },
    await flash(request, success("Your timer was stopped while you were away"))
  );
}

export async function productionEventAction(
  deps: ProductionEventDeps,
  {
    request,
    formData,
    companyId,
    userId
  }: {
    request: Request;
    /** Read by the route, whose gate depends on the action. */
    formData: FormData;
    companyId: string;
    userId: string;
  }
) {
  const validation = await validator(productionEventValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    id,
    action: productionAction,
    trackedEntityId,
    unitIndex,
    exclusive,
    allowOutOfOrder,
    pauseReasonId,
    notes,
    ...d
  } = validation.data;

  // A refusal stays on the page as a message; a failed write logs its cause.
  const refused = async (refusal: TimerRefusal) =>
    data(
      {},
      await flash(request, error(refusal.cause ?? null, refusal.message))
    );
  // The route's gate (`postingGate`) is the only page check: the shared timer trusts it.

  // A machine has one machine time. A Machine press ends every open Machine
  // event on the work center, from any operator or the sensor, in the same
  // transaction as the write it belongs to: the new event on a Start, the
  // end of this event on an End. Every event it ended is posted, as the
  // system: a timer's cost is a side effect of the timer.
  const timer = timerDeps(deps, { companyId, userId });

  if (productionAction === "Start") {
    const started = await startOperationTimer(timer, {
      companyId,
      employeeId: userId,
      jobOperationId: d.jobOperationId,
      type: d.type,
      workCenterId: d.workCenterId,
      trackedEntityId,
      unitIndex,
      exclusive: exclusive === "true",
      allowOutOfOrder: allowOutOfOrder === "true"
    });
    if (!started.ok) {
      // Step order Warn: the screen asks the operator to confirm, then resubmits.
      if (started.outOfOrder) {
        return data(
          {
            outOfOrder: started.outOfOrder,
            message: started.message
          } satisfies OutOfOrderRefusal,
          { status: 400 }
        );
      }
      return refused(started);
    }

    const label = `Started ${d.type.toLowerCase()}`;
    const text = !started.dropped
      ? label
      : started.unitId
        ? `${label} on the next open unit: the unit shown is not open here`
        : `${label} with no unit: the unit shown is not open here`;
    const stopped = endedMachineTimeNotice(started.endedMachineTime);
    return data(
      started.event,
      await flash(request, success(stopped ? `${text}. ${stopped}.` : text))
    );
  }

  if (!id) {
    return data({}, await flash(request, error(null, "No event id provided")));
  }
  // End on the event's own work center and type, not the form's.
  const ended = await endOperationTimer(timer, {
    companyId,
    userId,
    eventId: id,
    pauseReasonId,
    notes
  });
  if (!ended.ok) return refused(ended);
  const typeLabel = (ended.type ?? d.type).toLowerCase();
  return data(
    ended.event,
    await flash(request, success(`Paused ${typeLabel}`))
  );
}
