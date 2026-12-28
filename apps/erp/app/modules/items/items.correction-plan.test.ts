// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodChange } from "./items.models";
import {
  buildMethodSnapshot,
  changeSizeBetween,
  type MethodCorrectionRows,
  type MethodDocument,
  planMethodChange,
  snapshotChanges,
  planMethodLevels
} from "./items.utils";

// Corrections are edited through the same planner as the routing, so the
// editor's review and the commit refuse the same changes.

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

/**
 * Cut (op1) → Join (op2, a List step) → Check (op3, a Measurement step with
 * both limits and an Inspection step). "Redo" goes back to Cut when Join's
 * step reads Fail; "Rework" re-inspects.
 */
function routing(
  rows: Partial<MethodCorrectionRows> = {},
  over: Partial<MethodDocument> = {}
): MethodDocument {
  return {
    root: {
      type: "make",
      id: "mm",
      revisionRootId: "mm",
      revision: 1,
      status: "Draft",
      itemId: "ASSY",
      readableId: "ASSY",
      itemName: null,
      version: 1,
      itemType: "Part",
      scope: {}
    },
    rows: {
      operation: [
        row("op1", { order: 1, description: "Cut" }),
        row("op2", { order: 2, description: "Join" }),
        row("op3", { order: 3, description: "Check" })
      ],
      step: [
        row("task", { operationId: "op1", sortOrder: 1, type: "Task" }),
        row("fit", {
          operationId: "op2",
          sortOrder: 1,
          type: "List",
          listValues: ["Pass", "Fail", "Loose"]
        }),
        row("gauge", {
          operationId: "op3",
          sortOrder: 1,
          type: "Measurement",
          minValue: 1,
          maxValue: 2
        }),
        row("look", { operationId: "op3", sortOrder: 2, type: "Inspection" })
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
          id: "redo",
          name: "Redo",
          description: null,
          returnTo: "Earlier Operation",
          targetMethodOperationId: "op1",
          targetMethodOperationStepId: null,
          maxAttempts: 2,
          order: 1
        },
        {
          id: "rework",
          name: "Rework",
          description: null,
          returnTo: "Re-inspect",
          targetMethodOperationId: null,
          targetMethodOperationStepId: null,
          maxAttempts: null,
          order: 2
        }
      ],
      correctionTrigger: [
        {
          id: "on-fail",
          methodCorrectionId: "redo",
          methodOperationStepId: "fit",
          listValue: "Fail",
          measurementCondition: null
        },
        {
          id: "on-high",
          methodCorrectionId: "rework",
          methodOperationStepId: "gauge",
          listValue: null,
          measurementCondition: "Above Maximum"
        }
      ],
      ...rows
    },
    ...over
  };
}

function plan(changes: MethodChange[], doc = routing()) {
  let n = 0;
  return planMethodChange(doc, changes, {
    newId: (prefix) => `${prefix}_${++n}`
  });
}

const codes = (result: { refusals: { code: string; key: string }[] }) =>
  result.refusals.map((r) => [r.code, r.key]);

const newCorrection = (fields: Record<string, unknown>): MethodChange => ({
  op: "create",
  entity: "correction",
  ref: "new",
  fields: { name: "Grind", returnTo: "Continue", ...fields }
});

const newTrigger = (
  step: string,
  fields: Record<string, unknown>
): MethodChange => ({
  op: "create",
  entity: "correctionTrigger",
  ref: "t",
  parent: { lineageId: `L-${step}` },
  fields: { correction: { lineageId: "rework" }, ...fields }
});

describe("planning a correction", () => {
  it("is created last with its fields, and history names its operation by lineage", () => {
    const result = plan([
      newCorrection({
        returnTo: "Earlier Operation",
        targetOperation: { lineageId: "L-op1" },
        maxAttempts: 3
      })
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.corrections.inserts).toEqual([
      {
        id: "mcor_1",
        name: "Grind",
        description: null,
        returnTo: "Earlier Operation",
        targetMethodOperationId: "op1",
        targetMethodOperationStepId: null,
        maxAttempts: 3,
        order: 3
      }
    ]);
    expect(result.created).toEqual({
      new: { id: "mcor_1", lineageId: "mcor_1" }
    });
    expect(result.changes).toEqual([
      {
        entity: "correction",
        lineageId: "mcor_1",
        op: "create",
        fields: {
          name: { before: null, after: "Grind" },
          description: { before: null, after: null },
          returnTo: { before: null, after: "Earlier Operation" },
          targetOperation: { before: null, after: "L-op1" },
          targetStep: { before: null, after: null },
          maxAttempts: { before: null, after: 3 },
          order: { before: null, after: 3 }
        }
      }
    ]);
  });

  it("updates in place, by its id", () => {
    const result = plan([
      {
        op: "update",
        entity: "correction",
        lineageId: "rework",
        fields: { description: "Re-seat and re-torque", maxAttempts: 1 }
      }
    ]);

    expect(result.corrections.updates).toEqual([
      {
        id: "rework",
        data: { description: "Re-seat and re-torque", maxAttempts: 1 }
      }
    ]);
  });

  it("takes a name no other correction of the method has", () => {
    expect(codes(plan([newCorrection({ name: "Rework" })]))).toEqual([
      ["name_taken", "mcor_1"]
    ]);
  });

  it("needs a name", () => {
    expect(codes(plan([newCorrection({ name: "  " })]))).toEqual([
      ["required_field", "mcor_1"]
    ]);
  });

  it.each([0, -1, 1.5])("refuses %s attempts", (maxAttempts) => {
    expect(codes(plan([newCorrection({ maxAttempts })]))).toEqual([
      ["invalid_value", "mcor_1"]
    ]);
  });

  it("refuses a return rule it does not know", () => {
    expect(codes(plan([newCorrection({ returnTo: "Skip" })]))).toEqual([
      ["invalid_value", "mcor_1"]
    ]);
  });

  it("names an operation to go back to exactly when it goes back to an earlier operation", () => {
    expect(
      codes(plan([newCorrection({ returnTo: "Earlier Operation" })]))
    ).toEqual([["correction_target", "mcor_1"]]);
    expect(
      codes(plan([newCorrection({ targetOperation: { lineageId: "L-op1" } })]))
    ).toEqual([["correction_target", "mcor_1"]]);
  });

  it("goes back only to an operation of the routing", () => {
    expect(
      codes(
        plan([
          newCorrection({
            returnTo: "Earlier Operation",
            targetOperation: { lineageId: "L-elsewhere" }
          })
        ])
      )
    ).toEqual([["correction_target", "new"]]);
  });

  it("goes back to an operation before every operation whose result leads to it", () => {
    const result = plan([
      {
        op: "update",
        entity: "correction",
        lineageId: "redo",
        fields: { targetOperation: { lineageId: "L-op2" } }
      }
    ]);

    expect(result.refusals).toEqual([
      {
        code: "correction_target",
        entity: "correction",
        key: "redo",
        message:
          "Op 2 (Join) must come before Op 2 (Join), whose result leads to this correction"
      }
    ]);
  });

  it("refuses a reorder that puts the operation it goes back to after one that leads to it", () => {
    const result = plan([
      {
        op: "move",
        entity: "operation",
        lineageId: "L-op1",
        to: {},
        position: { after: { lineageId: "L-op2" } }
      }
    ]);

    expect(codes(result)).toEqual([["correction_target", "redo"]]);
  });

  it("drops its operation when it stops going back", () => {
    const result = plan([
      {
        op: "update",
        entity: "correction",
        lineageId: "redo",
        fields: { returnTo: "Continue" }
      }
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.corrections.updates).toEqual([
      {
        id: "redo",
        data: { returnTo: "Continue", targetMethodOperationId: null }
      }
    ]);
  });

  it("takes its triggers with it when deleted", () => {
    const result = plan([
      { op: "delete", entity: "correction", lineageId: "redo" }
    ]);

    expect(result.corrections.deletes).toEqual(["redo"]);
    expect(result.correctionTriggers.deletes).toEqual(["on-fail"]);
    expect(result.changes).toEqual([
      {
        entity: "correctionTrigger",
        lineageId: "on-fail",
        op: "delete",
        auto: true
      },
      { entity: "correction", lineageId: "redo", op: "delete" }
    ]);
  });

  it("loses the operation it goes back to when that operation is deleted, as the database does", () => {
    const result = plan([
      { op: "delete", entity: "operation", lineageId: "L-op1" }
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.corrections.updates).toEqual([
      { id: "redo", data: { targetMethodOperationId: null } }
    ]);
    expect(result.changes).toContainEqual({
      entity: "correction",
      lineageId: "redo",
      op: "update",
      auto: true,
      fields: { targetOperation: { before: "L-op1", after: null } }
    });
  });

  /** "Redo" starts at Op 1's only step. */
  const redoFromTask = () => {
    const doc = routing();
    doc.correctionRows!.correction[0]!.targetMethodOperationStepId = "task";
    return doc;
  };
  const setOn = (
    lineageId: string,
    fields: Record<string, unknown>
  ): MethodChange => ({
    op: "update",
    entity: "correction",
    lineageId,
    fields
  });
  const stepOf = (id: string) => ({ targetStep: { lineageId: `L-${id}` } });

  it("starts at a step of the operation it goes back to, named by lineage in history", () => {
    const result = plan([setOn("redo", stepOf("task"))]);

    expect(result.refusals).toEqual([]);
    expect(result.corrections.updates).toEqual([
      { id: "redo", data: { targetMethodOperationStepId: "task" } }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "correction",
        lineageId: "redo",
        op: "update",
        fields: { targetStep: { before: null, after: "L-task" } }
      }
    ]);
  });

  it("refuses a step the unit does not go back through", () => {
    // In another operation than the one it goes back to.
    expect(codes(plan([setOn("redo", stepOf("fit"))]))).toEqual([
      ["correction_target", "redo"]
    ]);
    // Re-inspect: in another operation than the check, or after the check.
    expect(codes(plan([setOn("rework", stepOf("fit"))]))).toEqual([
      ["correction_target", "rework"]
    ]);
    expect(codes(plan([setOn("rework", stepOf("look"))]))).toEqual([
      ["correction_target", "rework"]
    ]);
    expect(
      codes(
        plan([setOn("rework", { returnTo: "Continue", ...stepOf("gauge") })])
      )
    ).toEqual([["correction_target", "rework"]]);
  });

  it("re-inspects from a step up to the check that found the problem", () => {
    expect(plan([setOn("rework", stepOf("gauge"))]).refusals).toEqual([]);
  });

  it("starts at the first step again when it goes back elsewhere, or the step is deleted", () => {
    expect(
      plan([setOn("redo", { returnTo: "Re-inspect" })], redoFromTask())
        .corrections.updates
    ).toEqual([
      {
        id: "redo",
        data: {
          returnTo: "Re-inspect",
          targetMethodOperationId: null,
          targetMethodOperationStepId: null
        }
      }
    ]);

    const deleted = plan(
      [{ op: "delete", entity: "step", lineageId: "L-task" }],
      redoFromTask()
    );
    expect(deleted.refusals).toEqual([]);
    expect(deleted.corrections.updates).toEqual([
      { id: "redo", data: { targetMethodOperationStepId: null } }
    ]);
    expect(deleted.changes).toContainEqual({
      entity: "correction",
      lineageId: "redo",
      op: "update",
      auto: true,
      fields: { targetStep: { before: "L-task", after: null } }
    });
  });

  it("is refused on a document that has no corrections: a job's, a quote's, a correction's own", () => {
    const result = plan(
      [newCorrection({})],
      routing({}, { correctionRows: undefined })
    );

    expect(codes(result)).toEqual([["corrections_unsupported", "new"]]);
  });
});

describe("planning a correction trigger", () => {
  it("maps a List step's option, naming its step by lineage in history", () => {
    const result = plan([newTrigger("fit", { listValue: "Loose" })]);

    expect(result.refusals).toEqual([]);
    expect(result.correctionTriggers.inserts).toEqual([
      {
        id: "mctr_1",
        methodCorrectionId: "rework",
        methodOperationStepId: "fit",
        listValue: "Loose",
        measurementCondition: null
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "correctionTrigger",
        lineageId: "mctr_1",
        op: "create",
        fields: {
          step: { before: null, after: "L-fit" },
          correction: { before: null, after: "rework" },
          listValue: { before: null, after: "Loose" },
          measurementCondition: { before: null, after: null }
        }
      }
    ]);
  });

  it.each([
    ["fit", { listValue: "Cracked" }, '"Cracked" is not a value of this step'],
    [
      "look",
      { listValue: "Pass" },
      "An Inspection step maps only a failed result"
    ],
    [
      "task",
      { listValue: "Done" },
      "Only List and Inspection steps map values"
    ],
    [
      "fit",
      { measurementCondition: "Below Minimum" },
      "Only Measurement steps map out-of-range results"
    ]
  ] as const)(
    "maps only a result its step has: %s %o",
    (step, fields, message) => {
      const result = plan([newTrigger(step, fields)]);
      expect(result.refusals).toEqual([
        {
          code: "trigger_value",
          entity: "correctionTrigger",
          key: "mctr_1",
          message
        }
      ]);
    }
  );

  it("maps an Inspection step's fail", () => {
    expect(
      plan([newTrigger("look", { listValue: "Failed" })]).refusals
    ).toEqual([]);
  });

  it("maps a Measurement side only when the step has that limit", () => {
    const noMinimum = routing();
    noMinimum.rows.step = noMinimum.rows.step.map((s) =>
      s.id === "gauge" ? { ...s, minValue: null } : s
    );
    const result = plan(
      [newTrigger("gauge", { measurementCondition: "Below Minimum" })],
      noMinimum
    );

    expect(result.refusals.map((r) => r.message)).toEqual([
      "Set a minimum on the step first"
    ]);
  });

  it("names one result: a list value or a measurement condition", () => {
    expect(
      codes(
        plan([
          newTrigger("gauge", {
            listValue: "Fail",
            measurementCondition: "Below Minimum"
          })
        ])
      )
    ).toEqual([["invalid_value", "mctr_1"]]);
  });

  it("leads one step result to one correction", () => {
    expect(codes(plan([newTrigger("fit", { listValue: "Fail" })]))).toEqual([
      ["trigger_duplicate", "mctr_1"]
    ]);
  });

  it("moves a result to another correction by updating the trigger", () => {
    const result = plan([
      {
        op: "update",
        entity: "correctionTrigger",
        lineageId: "on-fail",
        fields: { correction: { lineageId: "rework" } }
      }
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.correctionTriggers.updates).toEqual([
      { id: "on-fail", data: { methodCorrectionId: "rework" } }
    ]);
  });

  it("is on a step of the routing", () => {
    expect(
      codes(plan([newTrigger("inside-a-correction", { listValue: "Fail" })]))
    ).toEqual([["invalid_parent", "t"]]);
  });

  it("names a correction created earlier in the same changeset", () => {
    const result = plan([
      newCorrection({}),
      {
        op: "create",
        entity: "correctionTrigger",
        ref: "t",
        parent: { lineageId: "L-fit" },
        fields: { correction: { ref: "new" }, listValue: "Loose" }
      }
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.correctionTriggers.inserts[0]?.methodCorrectionId).toBe(
      "mcor_1"
    );
  });

  it("goes when its List option is removed", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-fit",
        fields: { listValues: ["Pass", "Loose"] }
      }
    ]);

    expect(result.refusals).toEqual([]);
    expect(result.correctionTriggers.deletes).toEqual(["on-fail"]);
    expect(result.changes).toContainEqual({
      entity: "correctionTrigger",
      lineageId: "on-fail",
      op: "delete",
      auto: true
    });
  });

  it("goes when the Measurement limit it reads is cleared", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-gauge",
        fields: { maxValue: null }
      }
    ]);

    expect(result.correctionTriggers.deletes).toEqual(["on-high"]);
  });

  it("stays when its step changes in a way that keeps its result", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-fit",
        fields: { listValues: ["Fail", "Pass"] }
      }
    ]);

    expect(result.correctionTriggers.deletes).toEqual([]);
  });

  it("goes with its step", () => {
    const result = plan([
      { op: "delete", entity: "step", lineageId: "L-gauge" }
    ]);

    expect(result.correctionTriggers.deletes).toEqual(["on-high"]);
  });
});

describe("planMethodLevels", () => {
  const ctx = () => {
    let n = 0;
    return { newId: (prefix: string) => `${prefix}_${++n}` };
  };

  /** Rework's own level: one operation with one part. */
  const reworkLevel = (): MethodDocument => ({
    ...routing({}, { correctionRows: undefined }),
    root: { ...routing().root, scope: { methodCorrectionId: "rework" } },
    rows: {
      operation: [row("rop", { order: 1, description: "Re-seat" })],
      step: [],
      slide: [],
      parameter: [],
      tool: [],
      material: [
        row("rmat", { methodOperationId: "rop", itemId: "SHIM", order: 1 })
      ]
    }
  });

  it("creates a correction and its first operation in one save", () => {
    const result = planMethodLevels(
      routing(),
      [
        newCorrection({}),
        {
          op: "create",
          level: { ref: "new" },
          entity: "operation",
          ref: "op",
          fields: { processId: "grinding", description: "Grind" }
        }
      ],
      ctx()
    );

    expect(result.refusals).toEqual([]);
    expect(result.levels.map((l) => l.correctionId)).toEqual([null, "mcor_1"]);
    expect(result.levels[1]?.plan.rows.operation.inserts).toEqual([
      {
        id: "mop_2",
        lineageId: "lin_3",
        processId: "grinding",
        description: "Grind",
        makeMethodId: "mm",
        methodCorrectionId: "mcor_1",
        order: 1
      }
    ]);
    expect(result.created).toEqual({
      new: { id: "mcor_1", lineageId: "mcor_1" },
      op: { id: "mop_2", lineageId: "lin_3" }
    });
    expect(
      result.changes.map((c) => [c.entity, c.op, c.correctionId ?? null])
    ).toEqual([
      ["correction", "create", null],
      ["operation", "create", "mcor_1"]
    ]);
  });

  it("edits an existing correction's own rows by its id", () => {
    const result = planMethodLevels(
      routing(),
      [
        {
          op: "update",
          level: { lineageId: "rework" },
          entity: "operation",
          lineageId: "L-rop",
          fields: { description: "Re-seat and torque" }
        }
      ],
      { ...ctx(), levels: new Map([["rework", reworkLevel()]]) }
    );

    expect(result.refusals).toEqual([]);
    expect(result.changes).toEqual([
      {
        entity: "operation",
        lineageId: "L-rop",
        op: "update",
        fields: {
          description: { before: "Re-seat", after: "Re-seat and torque" }
        },
        correctionId: "rework"
      }
    ]);
  });

  it("names the level of a refusal on a correction's own rows", () => {
    const result = planMethodLevels(
      routing(),
      [
        {
          op: "update",
          level: { lineageId: "rework" },
          entity: "operation",
          lineageId: "L-gone",
          fields: { description: "x" }
        }
      ],
      { ...ctx(), levels: new Map([["rework", reworkLevel()]]) }
    );

    expect(result.refusals).toEqual([
      {
        code: "not_found",
        entity: "operation",
        key: "L-gone",
        message: "The row is not on this method",
        level: { lineageId: "rework" }
      }
    ]);
  });

  it("deletes a correction's own operations and parts with it, as history the engine made", () => {
    const result = planMethodLevels(
      routing(),
      [{ op: "delete", entity: "correction", lineageId: "rework" }],
      { ...ctx(), levels: new Map([["rework", reworkLevel()]]) }
    );

    expect(result.refusals).toEqual([]);
    expect(result.levels[1]?.plan.rows.operation.deletes).toEqual(["rop"]);
    expect(result.levels[1]?.plan.rows.material.deletes).toEqual(["rmat"]);
    expect(
      result.changes.map((c) => [
        c.entity,
        c.lineageId,
        c.op,
        c.auto ?? false,
        c.correctionId ?? null
      ])
    ).toEqual([
      ["correctionTrigger", "on-high", "delete", true, null],
      ["correction", "rework", "delete", false, null],
      ["material", "L-rmat", "delete", true, "rework"],
      ["operation", "L-rop", "delete", true, "rework"]
    ]);
  });

  it("refuses a change to the own rows of a correction the save deletes, or one not on the method", () => {
    const result = planMethodLevels(
      routing(),
      [
        { op: "delete", entity: "correction", lineageId: "rework" },
        {
          op: "delete",
          level: { lineageId: "rework" },
          entity: "operation",
          lineageId: "L-rop"
        },
        {
          op: "delete",
          level: { lineageId: "elsewhere" },
          entity: "operation",
          lineageId: "L-x"
        }
      ],
      { ...ctx(), levels: new Map([["rework", reworkLevel()]]) }
    );

    expect(result.refusals.map((r) => [r.key, r.message])).toEqual([
      ["L-rop", "The correction is deleted in this save"],
      ["L-x", "The correction is not on this method"]
    ]);
  });

  it("refuses a level on a document without corrections", () => {
    const result = planMethodLevels(
      routing({}, { correctionRows: undefined }),
      [
        {
          op: "delete",
          level: { lineageId: "rework" },
          entity: "operation",
          lineageId: "L-op1"
        }
      ],
      ctx()
    );

    expect(result.refusals.map((r) => r.code)).toEqual(["invalid_parent"]);
  });
});

describe("a version's snapshot of its corrections", () => {
  it("holds the step a correction starts at only when it names one, and shows it set and cleared", () => {
    const without = routing();
    const from = routing();
    from.correctionRows!.correction[0]!.targetMethodOperationStepId = "task";
    const before = buildMethodSnapshot(without);
    const after = buildMethodSnapshot(from);

    expect(after.corrections![0]).toMatchObject({ targetStep: "L-task" });
    expect(before.corrections![0]).not.toHaveProperty("targetStep");
    expect(snapshotChanges(before, after)).toEqual([
      expect.objectContaining({
        fields: { targetStep: { before: null, after: "L-task" } }
      })
    ]);
    expect(snapshotChanges(after, before)).toEqual([
      expect.objectContaining({
        fields: { targetStep: { before: "L-task", after: null } }
      })
    ]);
  });

  it("names each correction by its name and each row by its lineage", () => {
    const snapshot = buildMethodSnapshot(routing());

    expect(snapshot.corrections).toEqual([
      {
        name: "Redo",
        description: null,
        returnTo: "Earlier Operation",
        targetOperation: "L-op1",
        maxAttempts: 2,
        order: 1
      },
      {
        name: "Rework",
        description: null,
        returnTo: "Re-inspect",
        targetOperation: null,
        maxAttempts: null,
        order: 2
      }
    ]);
    expect(snapshot.correctionTriggers).toEqual([
      {
        correction: "Redo",
        step: "L-fit",
        listValue: "Fail",
        measurementCondition: null
      },
      {
        correction: "Rework",
        step: "L-gauge",
        listValue: null,
        measurementCondition: "Above Maximum"
      }
    ]);
  });

  // A snapshot taken before corrections were in it must hash the same.
  it("has no correction keys when the method has no corrections", () => {
    const snapshot = buildMethodSnapshot(
      routing({ correction: [], correctionTrigger: [] })
    );
    expect(Object.keys(snapshot).sort()).toEqual([
      "materialSteps",
      "materialUses",
      "rows",
      "toolSteps"
    ]);
  });

  it("makes a release Minor when a correction changes, and a Patch when only its words do", () => {
    const base = buildMethodSnapshot(routing());
    const reworded = routing();
    reworded.correctionRows!.correction[1] = {
      ...reworded.correctionRows!.correction[1]!,
      description: "Re-seat it"
    };
    const limited = routing();
    limited.correctionRows!.correction[1] = {
      ...limited.correctionRows!.correction[1]!,
      maxAttempts: 1
    };

    expect(changeSizeBetween(base, buildMethodSnapshot(reworded))).toBe(
      "Patch"
    );
    expect(changeSizeBetween(base, buildMethodSnapshot(limited))).toBe("Minor");
  });
});
