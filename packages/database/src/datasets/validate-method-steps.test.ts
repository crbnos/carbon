// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { satellite } from "./data/satellite/index.ts";
import type {
  BomLineSpec,
  CorrectionSpec,
  Dataset,
  MakeMethodSpec
} from "./types.ts";
import { validateDataset } from "./validate.ts";

// A copy of satellite with FS-1000's method patched. Only the touched arrays
// are copied: the dataset holds functions structuredClone refuses.
function withSpinner(
  patch: (method: MakeMethodSpec) => MakeMethodSpec
): Dataset {
  return {
    ...satellite,
    items: {
      ...satellite.items,
      methods: satellite.items.methods.map((method) =>
        method.readableId === "FS-1000" ? patch(method) : method
      )
    }
  };
}

const strip = satellite.items.methods
  .find((m) => m.readableId === "FS-1000")!
  .corrections!.find((c) => c.name === "Strip and rebuild")!;

function withCorrection(patch: Partial<CorrectionSpec>): Dataset {
  return withSpinner((method) => ({
    ...method,
    corrections: method.corrections!.map((c) =>
      c.name === strip.name ? { ...c, ...patch } : c
    )
  }));
}

function withLine(component: string, patch: Partial<BomLineSpec>): Dataset {
  return withSpinner((method) => ({
    ...method,
    bom: method.bom.map((line) =>
      line.component === component ? { ...line, ...patch } : line
    )
  }));
}

const spinnerViolations = (dataset: Dataset) =>
  validateDataset(dataset).filter((v) => v.includes('"FS-1000"'));

describe("validateDataset: method steps and corrections", () => {
  it("accepts FS-1000's steps, links, kit uses and corrections", () => {
    expect(spinnerViolations(satellite)).toEqual([]);
  });

  it("rejects a trigger on a step the operation does not have", () => {
    expect(
      spinnerViolations(
        withCorrection({
          triggers: [{ operation: 6, step: "No such step", listValue: "A" }]
        })
      )
    ).toEqual([expect.stringContaining("is not a step of bop order 6")]);
  });

  it("rejects a list value trigger on a Measurement step", () => {
    expect(
      spinnerViolations(
        withCorrection({
          backTo: 2,
          triggers: [
            { operation: 5, step: "Spin time from one flick", listValue: "A" }
          ]
        })
      )
    ).toEqual([expect.stringContaining("needs a List step, not Measurement")]);
  });

  it("rejects a list value that is not one of the step's values", () => {
    expect(
      spinnerViolations(
        withCorrection({
          triggers: [{ operation: 6, step: "Finish grade", listValue: "C" }]
        })
      )
    ).toEqual([expect.stringContaining('"C" is not one of the step\'s')]);
  });

  it("rejects a measurement condition the step has no limit for", () => {
    expect(
      spinnerViolations(
        withCorrection({
          triggers: [
            {
              operation: 5,
              step: "Spin time from one flick",
              measurementCondition: "Above Maximum"
            }
          ]
        })
      )
    ).toEqual([expect.stringContaining("needs the step's maxValue")]);
  });

  it("rejects going back to an operation that is not before the trigger", () => {
    expect(
      spinnerViolations(withCorrection({ backTo: 6, backToStep: undefined }))
    ).toEqual([expect.stringContaining("backTo 6 is not before")]);
  });

  it("rejects starting at a step the operation to go back to does not have", () => {
    expect(
      spinnerViolations(withCorrection({ backToStep: "Finish grade" }))
    ).toEqual([
      expect.stringContaining('"Finish grade" is not a step of bop order 2')
    ]);
  });

  it("rejects backTo on a correction that does not go back", () => {
    expect(
      spinnerViolations(
        withCorrection({ returnTo: "Continue", backToStep: undefined })
      )
    ).toEqual([
      expect.stringContaining('only with) returnTo "Earlier Operation"')
    ]);
  });

  it("rejects a part linked to a step of another operation", () => {
    expect(
      spinnerViolations(withLine("FS-3001", { steps: ["Box and label"] }))
    ).toEqual([expect.stringContaining('"Box and label" is not a step')]);
  });

  it("rejects a kit use of a part that is not in the kit", () => {
    expect(
      spinnerViolations(
        withLine("FS-1200", {
          uses: [
            {
              item: "FS-3001",
              quantity: 1,
              step: "Press top finger cap",
              operation: 3
            }
          ]
        })
      )
    ).toEqual([expect.stringContaining('not a part of the kit "FS-1200"')]);
  });

  it("rejects a kit use at an operation before the kit's", () => {
    expect(
      spinnerViolations(
        withLine("FS-1200", {
          operation: 3,
          uses: [
            {
              item: "FS-2002",
              quantity: 1,
              step: "Press center bearing",
              operation: 2
            }
          ]
        })
      )
    ).toEqual([
      expect.stringContaining("operation 2 is before the kit's operation 3")
    ]);
  });

  it("rejects a first operation that runs with the one before it", () => {
    expect(
      spinnerViolations(
        withSpinner((method) => ({
          ...method,
          bop: method.bop.map((op) =>
            op.order === 1 ? { ...op, operationOrder: "With Previous" } : op
          )
        }))
      )
    ).toEqual([
      expect.stringContaining("the first operation has no operation")
    ]);
  });
});
