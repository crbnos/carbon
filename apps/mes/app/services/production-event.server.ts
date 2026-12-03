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
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { validationError, validator } from "@carbon/form";
import {
  endOperationTimer,
  startOperationTimer,
  type TimerDeps,
  type TimerRefusal
} from "@carbon/lib/production/timer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import { productionEventValidator } from "#/services/models";
import { postEndedProductionEvents } from "#/services/operations.service";
import type { assignSerialNumberOnFirstTouch } from "#/services/serial-number.server";

export type ProductionEventDeps = {
  /** The operator's client. */
  client: SupabaseClient<Database>;
  serviceRole: SupabaseClient<Database>;
  db: () => Kysely<KyselyDatabase>;
  /** Numbers a unit on its first touch (`assignSerialNumberOnFirstTouch`). */
  numberUnit: typeof assignSerialNumberOnFirstTouch;
};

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
  const timer: TimerDeps = {
    ...deps,
    postEnded: (ids) =>
      postEndedProductionEvents(deps.serviceRole, { companyId, userId, ids })
  };

  if (productionAction === "Start") {
    const started = await startOperationTimer(timer, {
      companyId,
      employeeId: userId,
      jobOperationId: d.jobOperationId,
      type: d.type,
      workCenterId: d.workCenterId,
      trackedEntityId,
      unitIndex,
      exclusive: exclusive === "true"
    });
    if (!started.ok) return refused(started);

    const label = `Started ${d.type.toLowerCase()}`;
    return data(
      started.event,
      await flash(
        request,
        success(
          !started.dropped
            ? label
            : started.unitId
              ? `${label} on the next open unit: the unit shown is not open here`
              : `${label} with no unit: the unit shown is not open here`
        )
      )
    );
  }

  if (!id) {
    return data({}, await flash(request, error(null, "No event id provided")));
  }
  // End on the event's own work center and type, not the form's.
  const ended = await endOperationTimer(timer, {
    companyId,
    userId,
    eventId: id
  });
  if (!ended.ok) return refused(ended);
  const typeLabel = (ended.type ?? d.type).toLowerCase();
  return data(
    ended.event,
    await flash(request, success(`Paused ${typeLabel}`))
  );
}
