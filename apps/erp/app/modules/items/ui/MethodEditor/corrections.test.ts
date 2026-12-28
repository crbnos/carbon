// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import {
  correctionStartedBy,
  correctionTriggers,
  earlierOperations,
  likelyEarlierOperation,
  returnSteps,
  stepNumber,
  stepResultsOf,
  uniqueCorrectionName
} from "./corrections";
import { buildModel, rowKey, setFields, setTrigger } from "./state/model";

const doc = (): MethodDocument => ({
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
    status: "Draft",
    itemId: "A",
    readableId: "A",
    itemName: null,
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      { id: "op1", lineageId: "o1", order: 1 },
      { id: "op2", lineageId: "o2", order: 2 },
      { id: "op3", lineageId: "o3", order: 3 }
    ],
    step: [
      {
        id: "s3",
        lineageId: "s3",
        operationId: "op3",
        sortOrder: 1,
        type: "List",
        listValues: ["Good", "Burr"]
      }
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: []
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {},
    storageUnits: {}
  },
  correctionRows: {
    correction: [
      {
        id: "c1",
        name: "Rework",
        description: null,
        returnTo: "Re-inspect",
        targetMethodOperationId: null,
        targetMethodOperationStepId: null,
        maxAttempts: null,
        order: 1
      }
    ],
    correctionTrigger: [
      {
        id: "t1",
        methodCorrectionId: "c1",
        methodOperationStepId: "s3",
        listValue: "Burr",
        measurementCondition: null
      }
    ]
  }
});

describe("stepResultsOf", () => {
  it("lists a List step's options, an Inspection's fail and a Measurement's limited sides", () => {
    expect(stepResultsOf({ type: "List", listValues: ["A", "B"] })).toEqual([
      { listValue: "A", measurementCondition: null },
      { listValue: "B", measurementCondition: null }
    ]);
    expect(stepResultsOf({ type: "Inspection" })).toEqual([
      { listValue: "Failed", measurementCondition: null }
    ]);
    expect(stepResultsOf({ type: "Measurement", maxValue: 3 })).toEqual([
      { listValue: null, measurementCondition: "Above Maximum" }
    ]);
    expect(stepResultsOf({ type: "Task" })).toEqual([]);
  });
});

describe("earlierOperations", () => {
  it("offers only the operations before the one whose result starts the correction", () => {
    const m = buildModel(doc());
    expect(earlierOperations(m, rowKey("correction", "c1"))).toEqual([
      "operation:o1",
      "operation:o2"
    ]);
  });
});

describe("likelyEarlierOperation", () => {
  it("is the latest operation before the result that starts the correction", () => {
    const m = buildModel(doc());
    expect(likelyEarlierOperation(m, rowKey("correction", "c1"))).toBe(
      "operation:o2"
    );
  });

  it("is none while no result starts the correction", () => {
    const head = doc();
    head.correctionRows = { ...head.correctionRows!, correctionTrigger: [] };
    const m = buildModel(head);
    expect(likelyEarlierOperation(m, rowKey("correction", "c1"))).toBeNull();
  });
});

describe("returnSteps", () => {
  const C1 = rowKey("correction", "c1");
  /** Op 3 checks at its third of four steps; its second is off. */
  const checked = (
    returnTo: "Re-inspect" | "Earlier Operation" | "Continue"
  ) => {
    const head = doc();
    const step = (id: string, operationId: string, sortOrder: number) => ({
      id,
      lineageId: id,
      operationId,
      sortOrder,
      type: "Task",
      active: id !== "off"
    });
    const [check] = head.rows.step;
    head.rows.step = [
      step("cut", "op1", 1),
      step("wipe", "op3", 1),
      step("off", "op3", 2),
      { ...check!, sortOrder: 3 },
      step("pack", "op3", 4)
    ];
    const [correction] = head.correctionRows!.correction;
    head.correctionRows!.correction = [
      {
        ...correction!,
        returnTo,
        targetMethodOperationId: returnTo === "Earlier Operation" ? "op1" : null
      }
    ];
    return buildModel(head);
  };

  it("re-inspects from a step that is on, up to the check that found the problem", () => {
    expect(returnSteps(checked("Re-inspect"), C1)).toEqual([
      "step:wipe",
      "step:s3"
    ]);
  });

  it("offers the steps of the earlier operation, and none when it continues", () => {
    expect(returnSteps(checked("Earlier Operation"), C1)).toEqual(["step:cut"]);
    expect(returnSteps(checked("Continue"), C1)).toEqual([]);
  });

  it("numbers a step among the ones the operation runs", () => {
    const m = checked("Re-inspect");
    expect(stepNumber(m, rowKey("step", "s3"))).toBe(2);
    expect(stepNumber(m, rowKey("step", "off"))).toBeNull();
  });
});

describe("correctionStartedBy", () => {
  const STEP = rowKey("step", "s3");
  const C1 = rowKey("correction", "c1");

  it("names the correction a recorded list option starts, and none for an option that continues", () => {
    const m = buildModel(doc());
    expect(correctionStartedBy(m, STEP, { value: "Burr" })).toEqual({
      correction: C1,
      reason: "Burr"
    });
    expect(correctionStartedBy(m, STEP, { value: "Good" })).toBeNull();
  });

  it("names the correction a measurement below its lowest or above its highest allowed value starts", () => {
    const m = buildModel(doc());
    setFields(m, STEP, { type: "Measurement", minValue: 10, maxValue: 12 });
    setTrigger(
      m,
      STEP,
      { listValue: null, measurementCondition: "Below Minimum" },
      C1
    );
    expect(correctionStartedBy(m, STEP, { numericValue: 9.9 })).toEqual({
      correction: C1,
      reason: "Below Minimum"
    });
    // In range, and above the highest with no correction for that side.
    expect(correctionStartedBy(m, STEP, { numericValue: 10 })).toBeNull();
    expect(correctionStartedBy(m, STEP, { numericValue: 12.5 })).toBeNull();
  });
});

describe("correctionTriggers", () => {
  it("marks a trigger whose result its step no longer records", () => {
    const m = buildModel(doc());
    const c = rowKey("correction", "c1");
    expect(correctionTriggers(m, c).map((t) => t.gone)).toEqual([false]);
    setFields(m, rowKey("step", "s3"), { listValues: ["Good"] });
    expect(correctionTriggers(m, c).map((t) => t.gone)).toEqual([true]);
  });
});

describe("uniqueCorrectionName", () => {
  it("numbers a name another correction has", () => {
    const m = buildModel(doc());
    expect(uniqueCorrectionName(m, "Rework")).toBe("Rework 2");
    expect(uniqueCorrectionName(m, "Scrap")).toBe("Scrap");
  });
});
