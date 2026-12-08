// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type OperationType,
  type OperationView,
  type OperationViewFacts,
  operationViewFacts,
  resolveOperationView
} from "./operationView";

describe("resolveOperationView", () => {
  it.each<[OperationType | null, OperationViewFacts, OperationView]>([
    ["Assembly", {}, "assembly"],
    ["Assembly", { hasSteps: true }, "assembly"],
    ["Inspection", { hasSteps: true }, "inspection"],
    ["Process", { hasSteps: true }, "guided"],
    ["Process", { hasSteps: true, batchReleased: true }, "operation"],
    ["Process", {}, "operation"],
    ["Outside Processing", { hasSteps: true }, "operation"],
    [null, { hasSteps: true }, "operation"]
  ])("opens a %s operation with %o on the %s view", (type, facts, view) => {
    expect(resolveOperationView(type, facts)).toBe(view);
  });
});

describe("operationViewFacts", () => {
  it.each([
    [
      { batchId: null, batchStatus: null, authoredStepCount: 2 },
      { hasSteps: true, batchReleased: false }
    ],
    [
      { batchId: null, batchStatus: null, authoredStepCount: 0 },
      { hasSteps: false, batchReleased: false }
    ],
    [
      { batchId: "b1", batchStatus: "Active", authoredStepCount: 1 },
      { hasSteps: true, batchReleased: true }
    ],
    [
      { batchId: "b1", batchStatus: "Completing", authoredStepCount: 1 },
      { hasSteps: true, batchReleased: true }
    ],
    [
      { batchId: "b1", batchStatus: "Completed", authoredStepCount: 1 },
      { hasSteps: true, batchReleased: false }
    ],
    [
      { batchId: "b1", batchStatus: null, authoredStepCount: 1 },
      { hasSteps: true, batchReleased: true }
    ]
  ])("reads %o as %o", (input, facts) => {
    expect(operationViewFacts(input)).toEqual(facts);
  });
});
