// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TimedEvent } from "@carbon/shop-floor";
import { parseAbsolute, type ZonedDateTime } from "@internationalized/date";
import type { SampleRecord, WorkType } from "./ShopFloorPreview.sample";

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
 * Presses one work type's header timer at `at`: ends the running event, and
 * starts one of the pressed type unless it was the one running (the MES
 * clocks one type at a time).
 */
export function pressTimer(
  events: readonly TimedEvent[],
  workType: WorkType,
  at: ZonedDateTime
): TimedEvent[] {
  const stamp = at.toAbsoluteString();
  const open = events.find((event) => !event.endTime);
  const ended = events.map((event) =>
    event === open
      ? {
          ...event,
          endTime: stamp,
          // Seconds, as a production event stores it.
          duration:
            Math.max(
              0,
              at.compare(parseAbsolute(event.startTime, at.timeZone))
            ) / 1000
        }
      : event
  );
  if (open?.type === workType) return ended;
  return [
    ...ended,
    { id: `sample-${events.length}`, type: workType, startTime: stamp }
  ];
}
