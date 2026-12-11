// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StepRecord } from "@carbon/shop-floor";

/**
 * The job the shop floor preview runs. Nothing about it is stored: the
 * operator's records and timers live in the preview's state until it closes.
 */
export const SAMPLE_JOB = {
  readableId: "J-1042",
  quantity: 25,
  customer: "Northwind Fabrication",
  /** Shown when the method's item has no label in the document. */
  item: "SAMPLE-100",
  operator: { id: "sample-operator", name: "Sam Ortiz" }
} as const;

/** The operator's screen sizes, in CSS pixels, before the frame scales to fit. */
export const DEVICES = {
  tablet: { width: 1024, height: 700 },
  phone: { width: 390, height: 760 }
} as const;

export type Device = keyof typeof DEVICES;

/** What the sample operator recorded for a step: a Measurement's number, or the text of the other types. */
export type SampleRecord = StepRecord & { value?: string };

export type WorkType = "Setup" | "Labor" | "Machine";

/** One timer per work type: the time banked by earlier runs, and the `performance.now()` it last started at. */
export type SampleLabor = {
  workType: WorkType;
  since: number | null;
  banked: Readonly<Record<WorkType, number>>;
};

export const IDLE_LABOR: SampleLabor = {
  workType: "Labor",
  since: null,
  banked: { Setup: 0, Labor: 0, Machine: 0 }
};

/** Starts the chosen timer, or stops it and banks its time. */
export function toggleLabor(labor: SampleLabor, now: number): SampleLabor {
  if (labor.since === null) return { ...labor, since: now };
  const { workType, banked } = labor;
  return {
    ...labor,
    since: null,
    banked: { ...banked, [workType]: banked[workType] + now - labor.since }
  };
}
