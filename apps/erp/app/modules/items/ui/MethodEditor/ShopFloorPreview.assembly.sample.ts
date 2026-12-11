// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  SampleLabor,
  SampleRecord,
  WorkType
} from "./ShopFloorPreview.sample";

/** The sample job's records of an assembly, by unit and then step. */
export type UnitRecords = ReadonlyMap<
  number,
  ReadonlyMap<string, SampleRecord>
>;

export const NO_UNIT_RECORDS: UnitRecords = new Map();

/** Sets or clears one step's record for one unit, leaving the rest as they were. */
export function withRecord(
  records: UnitRecords,
  unit: number,
  stepId: string,
  record: SampleRecord | null
): UnitRecords {
  const steps = new Map(records.get(unit));
  if (record) steps.set(stepId, record);
  else steps.delete(stepId);
  const next = new Map(records);
  next.set(unit, steps);
  return next;
}

/**
 * Presses one work type's header timer: pauses it when it runs, else starts
 * it, ending any other running type first (the MES clocks one type at a time).
 */
export function pressTimer(
  labor: SampleLabor,
  workType: WorkType,
  now: number
): SampleLabor {
  const running = labor.since !== null;
  const banked = running
    ? {
        ...labor.banked,
        [labor.workType]:
          labor.banked[labor.workType] + now - (labor.since ?? now)
      }
    : labor.banked;
  if (running && labor.workType === workType)
    return { workType, since: null, banked };
  return { workType, since: now, banked };
}
