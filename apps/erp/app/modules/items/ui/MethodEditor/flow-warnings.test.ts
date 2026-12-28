// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodFlowCorrection } from "../../items.utils";
import type { FlowInput, FlowOperation, FlowPart } from "./flow-input";
import { methodFlowWarnings } from "./flow-warnings";
import type { RowKey } from "./state/model";

const op = (overrides: Partial<FlowOperation> = {}): FlowOperation => ({
  key: "operation:op10" as RowKey,
  id: "op10",
  number: 10,
  label: "10",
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

const part = (name: string, itemId: string): FlowPart => ({
  key: `material:${name}` as RowKey,
  itemId,
  quantity: 1,
  methodType: "Pull from Inventory",
  childMethodId: null,
  kitItemIds: [],
  consumption: {
    source: { type: "pick", storageUnitIds: [] },
    tracking: "Inventory",
    consumption: { type: "backflush" },
    at: null
  },
  usedAt: []
});

const listStep = {
  key: "step:check" as RowKey,
  id: "check",
  name: "Torque check",
  type: "List" as const,
  listValues: ["OK", "Loose"],
  minValue: null,
  maxValue: null,
  unitOfMeasureCode: null
};

const correction = (
  overrides: Partial<MethodFlowCorrection> = {}
): MethodFlowCorrection => ({
  id: "retorque",
  name: "Re-torque",
  returnTo: "Re-inspect",
  targetOperationKey: null,
  targetStepKey: null,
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
    offOperationKeys: new Set(),
    offStepIds: new Set(),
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
    expect(warnings({ unassignedParts: [part("glue", "GLUE")] })).toEqual([
      { code: "part-no-operation", target: "material:glue" }
    ]);
  });

  it("fires kit-part-listed-twice on the operation of a line whose part is also in a kit", () => {
    const kit = {
      ...part("kit", "FS-1200"),
      kitItemIds: ["FS-3001", "FS-3002"]
    };
    expect(
      warnings({
        operations: [
          op({ parts: [kit] }),
          op({
            key: "operation:op20" as RowKey,
            id: "op20",
            number: 20,
            parts: [part("bolt", "FS-3001"), part("nut", "FS-3002")]
          })
        ]
      })
    ).toEqual([{ code: "kit-part-listed-twice", target: "operation:op20" }]);
  });

  it("fires kit-part-listed-twice on a line with no operation whose part is in a kit", () => {
    const kit = { ...part("kit", "FS-1200"), kitItemIds: ["FS-3001"] };
    expect(
      warnings({
        operations: [op({ parts: [kit] })],
        unassignedParts: [part("bolt", "FS-3001")]
      })
    ).toEqual([
      { code: "part-no-operation", target: "material:bolt" },
      { code: "kit-part-listed-twice", target: "material:bolt" }
    ]);
  });

  it("stays silent on kit-part-listed-twice when no line repeats a kit's part", () => {
    const kit = { ...part("kit", "FS-1200"), kitItemIds: ["FS-3001"] };
    expect(
      warnings({
        operations: [op({ parts: [kit, part("washer", "FS-3009")] })]
      })
    ).toEqual([]);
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

  it("stays silent on an Earlier Operation correction with a limit and an operation before its trigger", () => {
    expect(
      warnings({
        operations: [
          op({ key: "operation:op5" as RowKey, id: "op5", number: 5 }),
          op({ steps: [listStep] })
        ],
        corrections: [
          correction({
            returnTo: "Earlier Operation",
            targetOperationKey: "operation:op5"
          })
        ]
      })
    ).toEqual([]);
  });

  it("fires unlimited-return on an Earlier Operation correction with no attempt limit", () => {
    expect(
      warnings({
        operations: [
          op({ key: "operation:op5" as RowKey, id: "op5", number: 5 }),
          op({ steps: [listStep] })
        ],
        corrections: [
          correction({
            returnTo: "Earlier Operation",
            targetOperationKey: "operation:op5",
            maxAttempts: null
          })
        ]
      })
    ).toEqual([{ code: "unlimited-return", target: "correction:retorque" }]);
  });

  it("fires no-return-target when the operation to go back to is unset or deleted", () => {
    for (const targetOperationKey of [null, "operation:gone"]) {
      expect(
        warnings({
          operations: [op({ steps: [listStep] })],
          corrections: [
            correction({ returnTo: "Earlier Operation", targetOperationKey })
          ]
        })
      ).toEqual([{ code: "no-return-target", target: "correction:retorque" }]);
    }
  });

  it("fires return-target-off, not no-return-target, when the operation to go back to is off", () => {
    expect(
      warnings({
        operations: [op({ steps: [listStep] })],
        offOperationKeys: new Set(["operation:op5"]),
        corrections: [
          correction({
            returnTo: "Earlier Operation",
            targetOperationKey: "operation:op5"
          })
        ]
      })
    ).toEqual([{ code: "return-target-off", target: "correction:retorque" }]);
  });

  it("fires trigger-step-off when a correction is triggered by a step that is off", () => {
    expect(
      warnings({
        operations: [op()],
        offStepIds: new Set(["check"]),
        corrections: [correction()]
      })
    ).toEqual([{ code: "trigger-step-off", target: "correction:retorque" }]);
  });

  it("fires return-target-not-earlier when the operation does not come before its trigger", () => {
    expect(
      warnings({
        operations: [
          op({ steps: [listStep] }),
          op({ key: "operation:op20" as RowKey, id: "op20", number: 20 })
        ],
        corrections: [
          correction({
            returnTo: "Earlier Operation",
            targetOperationKey: "operation:op20"
          })
        ]
      })
    ).toEqual([
      { code: "return-target-not-earlier", target: "correction:retorque" }
    ]);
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
