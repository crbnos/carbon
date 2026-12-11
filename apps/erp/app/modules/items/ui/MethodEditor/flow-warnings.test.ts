// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodFlowCorrection } from "../../items.utils";
import type { FlowInput, FlowOperation } from "./flow-input";
import { methodFlowWarnings } from "./flow-warnings";
import type { RowKey } from "./state/model";

const op = (overrides: Partial<FlowOperation> = {}): FlowOperation => ({
  key: "operation:op10" as RowKey,
  id: "op10",
  number: 10,
  operationOrder: "After Previous",
  operationType: "Process",
  description: "Cut",
  processId: "saw",
  workCenterId: "wc",
  operationSupplierProcessId: null,
  procedureId: null,
  steps: [],
  parameterCount: 0,
  toolCount: 0,
  parts: [],
  change: { isNew: false, edited: false, moved: false },
  ...overrides
});

const listStep = {
  key: "step:check" as RowKey,
  id: "check",
  name: "Torque check",
  type: "List" as const,
  listValues: ["OK", "Loose"]
};

const correction = (
  overrides: Partial<MethodFlowCorrection> = {}
): MethodFlowCorrection => ({
  id: "retorque",
  name: "Re-torque",
  returnTo: "Re-inspect",
  maxAttempts: 3,
  operations: [],
  materials: [],
  triggers: [
    { stepId: "check", listValue: "Loose", measurementCondition: null }
  ],
  ...overrides
});

const warnings = (overrides: Partial<FlowInput>) =>
  methodFlowWarnings({
    operations: [],
    unassignedParts: [],
    corrections: [],
    rework: [],
    deleted: [],
    ...overrides
  });

describe("methodFlowWarnings", () => {
  it("fires no-work-center on a Process, Assembly or Inspection operation with no work center", () => {
    expect(
      warnings({
        operations: [op({ operationType: "Inspection", workCenterId: null })]
      })
    ).toEqual([{ code: "no-work-center", target: "operation:op10" }]);
  });

  it("stays silent on no-work-center when the operation has one, or runs at a supplier", () => {
    expect(
      warnings({
        operations: [
          op(),
          op({
            operationType: "Outside Processing",
            workCenterId: null,
            operationSupplierProcessId: "sp"
          })
        ]
      })
    ).toEqual([]);
  });

  it("fires no-supplier-process on Outside Processing with no supplier process", () => {
    expect(
      warnings({
        operations: [
          op({ operationType: "Outside Processing", workCenterId: null })
        ]
      })
    ).toEqual([{ code: "no-supplier-process", target: "operation:op10" }]);
  });

  it("stays silent on no-supplier-process for an operation run in house", () => {
    expect(
      warnings({ operations: [op({ operationType: "Assembly" })] })
    ).toEqual([]);
  });

  it("fires part-no-operation for each part with no operation", () => {
    expect(warnings({ unassignedParts: ["material:glue" as RowKey] })).toEqual([
      { code: "part-no-operation", target: "material:glue" }
    ]);
  });

  it("stays silent on part-no-operation when every part has an operation", () => {
    expect(warnings({ operations: [op()] })).toEqual([]);
  });

  it("fires unreachable-correction on a correction no result leads to", () => {
    expect(warnings({ corrections: [correction({ triggers: [] })] })).toEqual([
      { code: "unreachable-correction", target: "correction:retorque" }
    ]);
  });

  it("stays silent on unreachable-correction when a result leads to it", () => {
    expect(
      warnings({
        operations: [op({ steps: [listStep] })],
        corrections: [correction()]
      })
    ).toEqual([]);
  });

  it("fires unlimited-reinspect on a Re-inspect correction with no attempt limit", () => {
    expect(
      warnings({
        corrections: [correction({ maxAttempts: null, triggers: [] })]
      })
    ).toEqual([
      { code: "unreachable-correction", target: "correction:retorque" },
      { code: "unlimited-reinspect", target: "correction:retorque" }
    ]);
  });

  it("stays silent on unlimited-reinspect when the correction continues", () => {
    expect(
      warnings({
        operations: [op({ steps: [listStep] })],
        corrections: [correction({ returnTo: "Continue", maxAttempts: null })]
      })
    ).toEqual([]);
  });

  it("stays silent on a List step that leads some values to a correction and lets the rest continue", () => {
    expect(
      warnings({
        operations: [op({ steps: [listStep] })],
        corrections: [correction()]
      })
    ).toEqual([]);
  });

  it("fires no-continuing-result on a List step that leads every value to a correction", () => {
    expect(
      warnings({
        operations: [op({ steps: [{ ...listStep, listValues: ["Loose"] }] })],
        corrections: [correction()]
      })
    ).toEqual([{ code: "no-continuing-result", target: "step:check" }]);
  });

  it("stays silent on no-continuing-result for an Inspection step, which has one result to map", () => {
    expect(
      warnings({
        operations: [
          op({
            steps: [{ ...listStep, type: "Inspection", listValues: [] }]
          })
        ],
        corrections: [
          correction({
            triggers: [
              {
                stepId: "check",
                listValue: "Failed",
                measurementCondition: null
              }
            ]
          })
        ]
      })
    ).toEqual([]);
  });
});
