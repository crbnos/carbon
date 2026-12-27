// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TimedEvent } from "@carbon/shop-floor";
import { parseAbsolute, type ZonedDateTime } from "@internationalized/date";
import type { SampleRecord, WorkType } from "./ShopFloorPreview.sample";
import {
  isGone,
  type MethodModel,
  operationLabel,
  type RowKey,
  rowValues
} from "./state/model";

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

/** A kit part a step uses, as the preview's step lists it. */
export type SampleKitPart = {
  key: string;
  itemId: string;
  /** Per unit of the parent at this step. */
  quantity: number;
  kitItemId: string | null;
  /** The number of the operation the kit is issued at; null when it has none of its own ("3a"). */
  kitOperationOrder: number | null;
};

/**
 * PURE. The kit parts placed at `step` as the editor holds them now
 * (`model.uses`), so the preview shows them where the operator sees them.
 * A use of a kit line that is deleted goes with it.
 */
export function kitPartsOfStep(
  model: MethodModel,
  step: RowKey
): SampleKitPart[] {
  return (model.uses.get(step) ?? []).flatMap((use) => {
    const kit = model.rows.get(use.kit);
    if (!kit || isGone(model, use.kit)) return [];
    const kitItemId = rowValues(kit, model.edits.get(use.kit)).itemId;
    const operation = model.parent.get(use.kit) ?? null;
    const label = operation ? operationLabel(model, operation) : "";
    return [
      {
        key: `${use.kit}:${use.itemId}`,
        itemId: use.itemId,
        quantity: use.quantity,
        kitItemId:
          typeof kitItemId === "string" && kitItemId ? kitItemId : null,
        kitOperationOrder: /^\d+$/.test(label) ? Number(label) : null
      }
    ];
  });
}
