// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An operation's time on the schedule boards. get_active_job_operations_by_location
// returns it with each operation; a board keeps it current from realtime
// productionEvent changes and reloads when a change cannot be applied.

import type { Json } from "@carbon/database";

export type OpenProductionEvent = {
  id: string;
  startTime: string;
  employeeId: string | null;
};

export type OperationProgress = {
  /** Seconds of the operation's finished events. */
  completedSeconds: number;
  /** Events still running: each adds the time since its start. */
  openEvents: OpenProductionEvent[];
};

/** The productionEvent columns a board re-reads on a realtime change. */
export const PRODUCTION_EVENT_COLUMNS =
  "id, jobOperationId, startTime, endTime, duration, employeeId";

export type ProductionEventRow = {
  id: string;
  jobOperationId: string;
  startTime: string;
  endTime: string | null;
  duration: number | null;
  employeeId: string | null;
};

export type ProductionEventChange = {
  op: "INSERT" | "UPDATE" | "DELETE";
  ids: string[];
  rows: ProductionEventRow[];
};

/** The progress of each operation, keyed by its id. */
export function progressByOperation(
  operations: {
    id: string;
    completedSeconds: number | null;
    openProductionEvents: Json;
  }[]
): Record<string, OperationProgress> {
  const progress: Record<string, OperationProgress> = {};
  for (const operation of operations) {
    progress[operation.id] = {
      completedSeconds: operation.completedSeconds ?? 0,
      openEvents: Array.isArray(operation.openProductionEvents)
        ? (operation.openProductionEvents as OpenProductionEvent[])
        : []
    };
  }
  return progress;
}

/**
 * Applies a realtime change. `resync` when the change touches time the board
 * cannot see (an edited or deleted finished event, a reopened event): the
 * caller reloads instead.
 */
export function applyProductionEventChange(
  progress: Record<string, OperationProgress>,
  change: ProductionEventChange
): { progress: Record<string, OperationProgress>; resync: boolean } {
  const next = { ...progress };

  if (change.op === "DELETE") {
    for (const id of change.ids) {
      const found = Object.entries(next).find(([, current]) =>
        current.openEvents.some((event) => event.id === id)
      );
      // A finished event's seconds are not attributed per event.
      if (!found) return { progress, resync: true };
      const [operationId, current] = found;
      next[operationId] = {
        ...current,
        openEvents: current.openEvents.filter((event) => event.id !== id)
      };
    }
    return { progress: next, resync: false };
  }

  for (const row of change.rows) {
    const current = next[row.jobOperationId];
    if (!current) continue; // Not on this board.
    const isOpen = current.openEvents.some((event) => event.id === row.id);

    if (row.endTime === null) {
      // An update to an event the board does not hold open was finished
      // (its seconds are counted) or moved from another operation.
      if (!isOpen && change.op === "UPDATE") return { progress, resync: true };
      const event = {
        id: row.id,
        startTime: row.startTime,
        employeeId: row.employeeId
      };
      next[row.jobOperationId] = {
        ...current,
        openEvents: isOpen
          ? current.openEvents.map((open) =>
              open.id === row.id ? event : open
            )
          : [...current.openEvents, event]
      };
    } else {
      // Finished without the board seeing it run: a manual entry or an edit.
      if (!isOpen) return { progress, resync: true };
      next[row.jobOperationId] = {
        completedSeconds: current.completedSeconds + (row.duration ?? 0),
        openEvents: current.openEvents.filter((event) => event.id !== row.id)
      };
    }
  }
  return { progress: next, resync: false };
}

/** Milliseconds on the operation at `nowMs`. */
export function elapsedMs(progress: OperationProgress, nowMs: number): number {
  let elapsed = progress.completedSeconds * 1000;
  for (const event of progress.openEvents) {
    elapsed += Math.max(0, nowMs - Date.parse(event.startTime));
  }
  return elapsed;
}
