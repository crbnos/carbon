// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { staysDownPastPlannedEnd } from "@carbon/planning";
import { parseAbsolute } from "@internationalized/date";

type Dispatch = {
  id: string;
  workCenterId: string | null;
  plannedEndTime: string | null;
  actualEndTime: string | null;
  status: Database["public"]["Enums"]["maintenanceDispatchStatus"];
  oeeImpact: Database["public"]["Enums"]["oeeImpact"];
};

/**
 * The delayed `carbon/schedule.inputs.changed` events that re-plan a work
 * center when an open offline dispatch's planned end passes while it still
 * holds the machine (`staysDownPastPlannedEnd`). Past that instant the
 * scheduler keeps the machine down to the horizon, but nothing is written
 * then, so without the event the stored schedule kept booking work from the
 * planned end on. `dispatches` are the company's open offline dispatches whose
 * planned end is still ahead; `joinedDispatchIds` those that take this work
 * center down through `maintenanceDispatchWorkCenter`.
 *
 * The event id is one per dispatch, work center and planned end, so every
 * notice before then books one recheck, and a moved planned end books another
 * (the old one re-plans for nothing).
 */
export function downtimeRecheckEvents(args: {
  companyId: string;
  workCenterId: string;
  dispatches: Dispatch[];
  joinedDispatchIds: Set<string>;
}) {
  const { companyId, workCenterId, dispatches, joinedDispatchIds } = args;
  return dispatches.flatMap((dispatch) =>
    dispatch.plannedEndTime &&
    staysDownPastPlannedEnd(dispatch) &&
    (dispatch.workCenterId === workCenterId ||
      joinedDispatchIds.has(dispatch.id))
      ? [
          {
            id: `downtime-recheck:${companyId}:${workCenterId}:${dispatch.id}:${dispatch.plannedEndTime}`,
            name: "carbon/schedule.inputs.changed" as const,
            data: {
              companyId,
              kind: "work-center" as const,
              reason: "Machine still down past its planned end",
              entityId: workCenterId
            },
            // An absolute instant, so epoch milliseconds are timezone-free.
            ts: parseAbsolute(dispatch.plannedEndTime, "UTC").toDate().getTime()
          }
        ]
      : []
  );
}
