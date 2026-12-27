// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { EventTotals, TimedEvent } from "@carbon/shop-floor";
import { useEventTotals } from "@carbon/shop-floor/ui";

type WorkType = "Setup" | "Labor" | "Machine";

/**
 * The timer button: one work type's time logged by this operator plus their running time.
 */
export function useWorkTypeElapsed({
  events,
  workType,
  openEvent,
  employeeId,
  frozen = false
}: {
  events: TimedEvent[];
  workType: WorkType;
  openEvent: { id: string; startTime: string } | null;
  employeeId: string;
  frozen?: boolean;
}) {
  // A just-started event can reach `openEvent` before it reaches `events`.
  const timed =
    openEvent && !events.some((e) => e.id === openEvent.id)
      ? [
          ...events,
          {
            id: openEvent.id,
            type: workType,
            startTime: openEvent.startTime,
            endTime: null,
            duration: null,
            employeeId
          }
        ]
      : events;
  // Machine time is the machine's (the sensor logs it with no operator), so it is not filtered.
  const totals = useEventTotals(
    timed,
    frozen,
    workType === "Machine" ? undefined : employeeId
  );
  return totals[workType.toLowerCase() as keyof EventTotals];
}
