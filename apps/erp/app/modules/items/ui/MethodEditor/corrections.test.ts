// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import {
  correctionTriggers,
  earlierOperations,
  stepResultsOf,
  uniqueCorrectionName
} from "./corrections";
import { buildModel, rowKey, setFields } from "./state/model";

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
