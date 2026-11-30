// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The world the placement tests share: open work centers from a Monday at
// midnight UTC, and operations of 4 labor hours.

import { parseAbsolute } from "@internationalized/date";
import type { ResourceCapacityData } from "./slot-allocator.ts";
import type { ScheduledOperation } from "./types.ts";
import {
  type FiniteSchedulingContext,
  WorkCenterSelector,
  workCenterPools
} from "./work-center-selector.ts";

export const utc = (iso: string) =>
  parseAbsolute(iso, "UTC").toDate().getTime();

export const HOUR = 3_600_000;
export const NOW = utc("2026-01-05T00:00:00.000Z"); // Monday
export const WINDOWS_END = utc("2026-02-05T00:00:00.000Z");
/** Open around the clock, so hours of work are hours on the clock. */
export const OPEN = [{ start: NOW, end: WINDOWS_END }];

export const openCenters = (
  ...ids: string[]
): Map<string, ResourceCapacityData> =>
  new Map(
    ids.map((id) => [
      id,
      { workCenter: { id }, windows: OPEN, reservations: [] }
    ])
  );

export function makeContext(
  overrides: Partial<FiniteSchedulingContext> = {}
): FiniteSchedulingContext {
  return {
    capacityByWorkCenter: openCenters("wc1"),
    requirementByProcess: new Map(),
    employeesByAbility: new Map(),
    reservationsByEmployee: new Map(),
    dependencies: [],
    now: NOW,
    horizonDays: 365,
    windowsEnd: WINDOWS_END,
    peopleByWorkCenter: new Map(),
    assignmentsByEmployee: new Map(),
    requiresStaffing: false,
    peopleBudgets: new Map(),
    windowsByEmployee: new Map(),
    locationWindows: OPEN,
    clockedInByOperation: new Map(),
    timeZone: "UTC",
    operationsWithEvents: new Set<string>(),
    ...overrides
  };
}

export function makeOp(
  overrides: Partial<ScheduledOperation> & { id: string }
): ScheduledOperation {
  return {
    jobId: "job-1",
    processId: "proc-1",
    workCenterId: null,
    startDate: null,
    dueDate: null,
    priority: 1,
    durationHours: 2,
    durationDays: 1,
    hasConflict: false,
    conflictReason: null,
    setupTime: 0,
    laborTime: 4,
    laborUnit: "Total Hours",
    machineTime: 0,
    machineUnit: "Total Hours",
    operationQuantity: 1,
    quantityComplete: 0,
    ...overrides
  };
}

/** A selector over `ctx`. A process with no pool runs on an operation's own
 *  work center. */
export function makeSelector(
  ctx: FiniteSchedulingContext,
  pools: Record<string, string[]> = {}
): WorkCenterSelector {
  const selector = new WorkCenterSelector(
    workCenterPools(
      Object.entries(pools).map(([id, workCenters]) => ({ id, workCenters })),
      Object.values(pools)
        .flat()
        .map((id) => ({ id }))
    )
  );
  selector.setFiniteContext(ctx);
  return selector;
}

/** Places the operations of one job with no due date. */
export function place(
  operations: ScheduledOperation[],
  ctx: FiniteSchedulingContext,
  pools?: Record<string, string[]>
) {
  const selector = makeSelector(ctx, pools);
  const selections = selector.selectWorkCentersForOperations(operations, {
    jobDueDate: null
  });
  return { selections, reservations: selector.getPlannedReservations() };
}
