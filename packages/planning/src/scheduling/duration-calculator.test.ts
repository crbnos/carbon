// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  calculateDurationHours,
  remainingFractions,
  remainingWorkHours
} from "./duration-calculator.ts";
import type { BaseOperation } from "./types.ts";

function op(overrides: Partial<BaseOperation>): BaseOperation {
  return {
    jobId: "job-1",
    processId: "proc-1",
    ...overrides
  };
}

// Setup, then labor and machine side by side: the longer of the two.
it.each<[string, Partial<BaseOperation>, number]>([
  [
    "machine-bound",
    {
      setupTime: 30,
      setupUnit: "Total Minutes",
      laborTime: 5,
      laborUnit: "Total Minutes",
      machineTime: 20,
      machineUnit: "Total Hours"
    },
    20.5
  ],
  [
    "labor and machine equal",
    {
      setupTime: 1,
      setupUnit: "Total Hours",
      laborTime: 20,
      laborUnit: "Total Hours",
      machineTime: 20,
      machineUnit: "Total Hours"
    },
    21
  ],
  ["unattended", { machineTime: 8, machineUnit: "Total Hours" }, 8],
  [
    // 30 pieces x 2 min = 1h labor; machine 30h
    "per piece",
    {
      operationQuantity: 30,
      laborTime: 2,
      laborUnit: "Minutes/Piece",
      machineTime: 1,
      machineUnit: "Hours/Piece"
    },
    30
  ]
])(
  "%s: the duration is setup plus the longer of labor and machine",
  (_name, fields, hours) => {
    expect(calculateDurationHours(op(fields))).toBe(hours);
  }
);

// --- remaining-work netting -------------------------------------------------

it("remainingFractions: not started (0% complete, no event) = full work + full setup", () => {
  expect(
    remainingFractions({ operationQuantity: 10, quantityComplete: 0 }, false)
  ).toEqual({ setup: 1, work: 1 });
});

it("remainingFractions: 50% complete with a production event nets half the work, no setup", () => {
  expect(
    remainingFractions({ operationQuantity: 10, quantityComplete: 5 }, true)
  ).toEqual({ setup: 0, work: 0.5 });
});

it("remainingFractions: fully complete (100%) with an event = no work, no setup", () => {
  expect(
    remainingFractions({ operationQuantity: 10, quantityComplete: 10 }, true)
  ).toEqual({ setup: 0, work: 0 });
});

it("remainingFractions: started but 0% done keeps full work, drops setup", () => {
  // A production event exists (setup done) but no quantity is complete yet.
  expect(
    remainingFractions({ operationQuantity: 10, quantityComplete: 0 }, true)
  ).toEqual({ setup: 0, work: 1 });
});

it("remainingFractions: over-complete clamps work to 0, not negative", () => {
  expect(
    remainingFractions({ operationQuantity: 10, quantityComplete: 12 }, true)
  ).toEqual({ setup: 0, work: 0 });
});

it("remainingFractions: null quantities default to full work", () => {
  expect(
    remainingFractions(
      { operationQuantity: null, quantityComplete: null },
      false
    )
  ).toEqual({ setup: 1, work: 1 });
  // null operationQuantity → treated as 1; 1 complete of 1 = done
  expect(
    remainingFractions({ operationQuantity: null, quantityComplete: 1 }, true)
  ).toEqual({ setup: 0, work: 0 });
});

// 1h setup + 4h labor + 6h machine on 10 pieces, half of them made.
const halfDone = op({
  operationQuantity: 10,
  quantityComplete: 5,
  setupTime: 1,
  setupUnit: "Total Hours",
  laborTime: 0.4,
  laborUnit: "Hours/Piece",
  machineTime: 0.6,
  machineUnit: "Hours/Piece"
});

it("remainingWorkHours: labor and machine overlap, so the duration is setup + the longer of the two", () => {
  expect(
    remainingWorkHours({ ...halfDone, quantityComplete: 0 }, false)
  ).toEqual({
    setupHours: 1,
    laborHours: 4,
    machineHours: 6,
    durationHours: 7,
    attendedHours: 5
  });
});

it("remainingWorkHours: a started operation keeps only the work left and no setup", () => {
  expect(remainingWorkHours(halfDone, true)).toEqual({
    setupHours: 0,
    laborHours: 2,
    machineHours: 3,
    durationHours: 3,
    attendedHours: 2
  });
});
