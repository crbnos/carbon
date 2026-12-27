// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A work type with its own timer. */
export type WorkType = "Setup" | "Labor" | "Machine";

/** Planned time per work type, in milliseconds. */
export type WorkDurations = {
  setup: number;
  labor: number;
  machine: number;
};

/**
 * The header timers of a job operation: each work type it plans time for,
 * in Setup, Labor, Machine order. With none planned, Labor, so time can
 * always be recorded.
 */
export function operationTimerTypes(planned: WorkDurations): WorkType[] {
  const types: WorkType[] = [];
  if (planned.setup > 0) types.push("Setup");
  if (planned.labor > 0) types.push("Labor");
  if (planned.machine > 0) types.push("Machine");
  return types.length > 0 ? types : ["Labor"];
}
