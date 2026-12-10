// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { applyChanges, baseValuesFor, draftConflicts } from "./apply-changes";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const head: MethodDocument = {
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 3,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      row("op10", { order: 1, description: "Cut", makeMethodId: "mm" }),
      row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
    ],
    step: [
      row("s1", { operationId: "op10", sortOrder: 1, name: "Saw" }),
      row("s2", { operationId: "op20", sortOrder: 1, name: "Weld" })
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
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {}
  }
};

const stepsOf = (doc: MethodDocument) =>
  doc.rows.step.map(({ id, operationId, name }) => ({ id, operationId, name }));

describe("applyChanges", () => {
  it("marks a step moved to another operation, and only it", () => {
    const working = applyChanges(head, [
      {
        op: "move",
        entity: "step",
        lineageId: "L-s1",
        to: { operation: { lineageId: "L-op20" } }
      }
    ]);
    expect(stepsOf(working.doc)).toEqual([
      { id: "s1", operationId: "op20", name: "Saw" },
      { id: "s2", operationId: "op20", name: "Weld" }
    ]);
    expect([...working.marks]).toEqual([["step:L-s1", "moved"]]);
  });

  it("nests a step created under an operation created in the same changes", () => {
    const working = applyChanges(head, [
      {
        op: "create",
        entity: "operation",
        ref: "op",
        fields: { description: "Paint", processId: "PAINT" }
      },
      {
        op: "create",
        entity: "step",
        ref: "step",
        parent: { ref: "op" },
        fields: { name: "Mask", type: "Task" }
      }
    ]);
    const operation = working.created.op!;
    expect(stepsOf(working.doc).at(-1)).toEqual({
      id: working.created.step!.id,
      operationId: operation.id,
      name: "Mask"
    });
    expect(working.marks.get(`operation:${operation.lineageId}`)).toBe("added");
  });

  it("keeps a deleted step on the outline, marked, and its operation unmarked", () => {
    const working = applyChanges(head, [
      { op: "delete", entity: "step", lineageId: "L-s2" }
    ]);
    expect(stepsOf(working.doc)).toEqual(stepsOf(head));
    expect([...working.marks]).toEqual([["step:L-s2", "deleted"]]);
  });

  it("lists a change the server will refuse and applies nothing of it", () => {
    const working = applyChanges(head, [
      {
        op: "update",
        entity: "step",
        lineageId: "L-gone",
        fields: { name: "X" }
      }
    ]);
    expect(working.refusals.map((r) => r.code)).toEqual(["not_found"]);
    expect(working.doc.rows).toEqual(head.rows);
    expect(working.marks.size).toBe(0);
  });
});

describe("a resumed draft", () => {
  const rename = {
    op: "update",
    entity: "step",
    lineageId: "L-s1",
    fields: { name: "Cut to length" }
  } as const;

  it("keeps the value a field had when it was first edited", () => {
    const first = baseValuesFor(head, {}, [rename]);
    expect(
      baseValuesFor(head, first, [{ ...rename, fields: { name: "Again" } }])
    ).toEqual({
      "step:L-s1:name": "Saw"
    });
  });

  it("conflicts on a field saved since, and on a row deleted since", () => {
    const base = { "step:L-s1:name": "Saw", "step:L-s2:name": "Weld" };
    const saved: MethodDocument = {
      ...head,
      rows: {
        ...head.rows,
        step: [{ ...head.rows.step[0]!, name: "Saw blade" }]
      }
    };
    expect(draftConflicts(head, base)).toEqual([]);
    expect(draftConflicts(saved, base)).toEqual([
      { entity: "step", lineageId: "L-s1", field: "name" },
      { entity: "step", lineageId: "L-s2" }
    ]);
  });
});
