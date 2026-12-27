// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MethodDocument } from "../../../items.utils";
import { createMethodEditorStore } from "./store";

const head = (revision = 6): MethodDocument => ({
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision,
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
      { id: "op10", lineageId: "o10", order: 1, description: "Cut" },
      { id: "op20", lineageId: "o20", order: 2, description: "Weld" }
    ],
    step: [],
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
  }
});

const store = (
  draft: Parameters<typeof createMethodEditorStore>[0]["draft"] = null
) => {
  let n = 0;
  return createMethodEditorStore({
    root: { type: "make", id: "mm" },
    head: head(),
    draft,
    newLineageId: () => `new${++n}`
  });
};

const fetchMock = vi.fn(
  async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(null, { status: 200 })
);
const requests = () =>
  fetchMock.mock.calls.map(([, init]) => ({
    method: init?.method,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
  }));

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createMethodEditorStore", () => {
  it("one undo takes back one field commit, and a new command clears redo", () => {
    const s = store();
    const { setFields, undo, redo } = s.getState();
    setFields("operation:o10", { description: "Laser" });
    setFields("operation:o10", { setupTime: 2 });
    undo();
    expect(s.getState().changeset().changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o10",
        fields: { description: "Laser" }
      }
    ]);
    expect(s.getState().canRedo).toBe(true);
    redo();
    undo();
    setFields("operation:o20", { description: "Braze" });
    expect(s.getState().canRedo).toBe(false);
  });

  it("a tool made for a step is linked to it, and one undo takes back both", () => {
    const s = store();
    const step = s.getState().create({
      entity: "step",
      parent: "operation:o10",
      fields: { name: "Drill", type: "Task" }
    });
    const tool = s.getState().create(
      {
        entity: "tool",
        parent: "operation:o10",
        fields: { toolId: "drill" }
      },
      step!
    );
    expect(s.getState().model.links.get(step!)).toEqual([
      { entity: "toolStep", target: tool, quantity: null }
    ]);
    s.getState().undo();
    expect(s.getState().model.links.get(step!)).toBeUndefined();
    expect(s.getState().model.rows.has(tool!)).toBe(false);
    expect(s.getState().model.rows.has(step!)).toBe(true);
  });

  it("a correction made for a step's result is sent it, and one undo takes back both", () => {
    const s = store();
    const step = s.getState().create({
      entity: "step",
      parent: "operation:o10",
      fields: { name: "Check", type: "Inspection" }
    })!;
    const failed = { listValue: "Failed", measurementCondition: null };
    const correction = s.getState().createCorrectionFor(step, failed, {
      name: "Check rework",
      returnTo: "Re-inspect",
      order: 1
    });
    expect(s.getState().model.triggers.get(step)).toEqual([
      expect.objectContaining({ listValue: "Failed", correction })
    ]);
    s.getState().undo();
    expect(s.getState().model.triggers.get(step)).toBeUndefined();
    expect(s.getState().model.rows.has(correction!)).toBe(false);
    expect(s.getState().model.rows.has(step)).toBe(true);
  });

  it("a field edit leaves another row's selected state as it was", () => {
    const s = store();
    const other = vi.fn();
    s.subscribe((state, prev) => {
      if (
        state.model.edits.get("operation:o20") !==
        prev.model.edits.get("operation:o20")
      )
        other();
    });
    s.getState().setFields("operation:o10", { description: "Laser" });
    expect(other).not.toHaveBeenCalled();
  });

  it("a copy that does not persist never writes the user's draft", async () => {
    // A request under review shares the root of the approver's own draft.
    const s = createMethodEditorStore({
      root: { type: "make", id: "mm" },
      head: head(),
      draft: null,
      persist: false
    });
    s.getState().setFields("operation:o10", { description: "Laser" });
    await vi.advanceTimersByTimeAsync(10_000);
    await s.getState().flush();
    const changes = s.getState().changeset().changes;
    s.getState().discard();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o10",
        fields: { description: "Laser" }
      }
    ]);
  });

  it("saves the draft two seconds after the last change, once", async () => {
    const s = store();
    s.getState().setFields("operation:o10", { description: "Laser" });
    await vi.advanceTimersByTimeAsync(1500);
    s.getState().setFields("operation:o10", { description: "Plasma" });
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(requests()).toEqual([
      {
        method: "PUT",
        body: {
          baseRevision: 6,
          changes: [
            {
              op: "update",
              entity: "operation",
              lineageId: "o10",
              fields: { description: "Plasma" }
            }
          ],
          baseValues: { "operation:o10:description": "Cut" }
        }
      }
    ]);
    expect(s.getState().draftState).toBe("saved");
  });

  it("flush saves a waiting draft now; an emptied draft is deleted and starts on the head", async () => {
    const s = store({
      baseRevision: 5,
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: "o10",
          fields: { description: "Laser" }
        }
      ],
      baseValues: { "operation:o10:description": "Saw" }
    });
    expect(s.getState().baseRevision).toBe(5);
    s.getState().setFields("operation:o10", { description: "Cut" });
    await s.getState().flush();
    expect(requests()).toEqual([{ method: "DELETE", body: undefined }]);
    expect(s.getState().baseRevision).toBe(6);
  });

  it("files the preview's refusals and conflicts under their rows", () => {
    const s = store();
    const refusal = {
      code: "required_field",
      entity: "workInstruction",
      key: "o10",
      message: "x"
    } as const;
    const conflict = {
      entity: "operation",
      lineageId: "o20",
      field: "description",
      revision: 7
    } as const;
    s.getState().setPreview({
      diff: null,
      refusals: [refusal],
      conflicts: [conflict]
    });
    expect(s.getState().issues.get("operation:o10")).toEqual({
      refusals: [refusal],
      conflicts: []
    });
    expect(s.getState().issues.get("operation:o20")).toEqual({
      refusals: [],
      conflicts: [conflict]
    });
  });

  it("rebase keeps the changes on the newer head and clears history", () => {
    const s = store();
    s.getState().setFields("operation:o10", { description: "Laser" });
    s.getState().rebase(head(7));
    expect(s.getState().baseRevision).toBe(7);
    expect(s.getState().canUndo).toBe(false);
    expect(s.getState().changeset().changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o10",
        fields: { description: "Laser" }
      }
    ]);
  });

  it("a refresh takes a waiting request's value as the base, and keeps the changes and the base revision", () => {
    const s = store();
    s.getState().setFields("operation:o10", { setupTime: 2 });
    const waiting = head(7);
    waiting.rows.operation[0]!.description = "Laser";
    s.getState().refresh({ ...waiting, waiting: [] });
    s.getState().setFields("operation:o10", { description: "Plasma" });

    const { changes, baseValues, baseRevision } = s.getState().changeset();
    expect(changes).toMatchObject([
      { fields: { setupTime: 2, description: "Plasma" } }
    ]);
    expect(baseValues["operation:o10:description"]).toBe("Laser");
    expect(baseRevision).toBe(6);
  });

  it("a refresh with nothing unsaved moves to the new head's revision", () => {
    const s = store();
    s.getState().refresh(head(7));
    expect(s.getState().changeset()).toMatchObject({
      changes: [],
      baseRevision: 7
    });
  });

  it("a draft made on a rejected request's value takes the saved one as its base", () => {
    const s = createMethodEditorStore({
      root: { type: "make", id: "mm" },
      head: head(),
      onWaiting: true,
      draft: {
        baseRevision: 6,
        changes: [
          {
            op: "update",
            entity: "operation",
            lineageId: "o10",
            fields: { description: "Plasma" }
          }
        ],
        baseValues: { "operation:o10:description": "Laser" }
      }
    });
    expect(s.getState().changeset().baseValues).toEqual({
      "operation:o10:description": "Cut"
    });
  });

  it("drops changes to rows another commit removed, keeping the rest", () => {
    const s = store();
    s.getState().setFields("operation:o10", { description: "Laser" });
    s.getState().setFields("operation:o20", { description: "TIG" });
    const gone = head(7);
    gone.rows.operation = gone.rows.operation.filter((r) => r.id === "op10");
    s.getState().rebase(gone);
    // The edit to Op 20 can no longer apply, so it would only be refused.
    expect(s.getState().model.extra).toHaveLength(1);
    s.getState().dropUnapplied();
    expect(s.getState().model.extra).toEqual([]);
    expect(s.getState().changeset().changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o10",
        fields: { description: "Laser" }
      }
    ]);
  });

  it("adds picked values' names without an undo step, and keeps them over a rebase", () => {
    const s = store();
    const before = s.getState().labels;
    s.getState().addLabels({ workCenters: {} });
    expect(s.getState().labels).toBe(before);
    s.getState().addLabels({ workCenters: { wc1: "TIG" } });
    const after = s.getState().labels;
    expect(after.workCenters).toEqual({ wc1: "TIG" });
    expect(after.items).toBe(before.items);
    expect(s.getState().canUndo).toBe(false);
    s.getState().addLabels({ workCenters: { wc1: "TIG" } });
    expect(s.getState().labels).toBe(after);
    s.getState().rebase(head(7));
    expect(s.getState().labels.workCenters).toEqual({ wc1: "TIG" });
    s.getState().committed(head(8));
    expect(s.getState().labels.workCenters).toEqual({});
  });

  it("a copy from another method is one undo step that brings the source's names", () => {
    const s = store();
    const other = head();
    const source = {
      ...other,
      root: { ...other.root, id: "src", itemId: "OTHER" },
      rows: {
        ...other.rows,
        operation: [
          { id: "sop", lineageId: "so", order: 1, description: "Mill" }
        ]
      },
      labels: { ...other.labels, workCenters: { wc9: "Mill 3" } }
    };
    s.getState().setFields("operation:o10", { description: "Laser" });
    expect(
      s
        .getState()
        .replace(source, { billOfMaterial: true, billOfProcess: true })
    ).toBe(true);
    expect(s.getState().labels.workCenters).toEqual({ wc9: "Mill 3" });
    const changes = s.getState().changeset().changes;
    expect(changes.map((c) => `${c.op} ${c.entity}`)).toEqual([
      "create operation",
      "delete operation",
      "delete operation"
    ]);
    s.getState().undo();
    // The edit made before the copy is still there.
    expect(s.getState().changeset().changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o10",
        fields: { description: "Laser" }
      }
    ]);
    s.getState().redo();
    expect(s.getState().changeset().changes).toEqual(changes);
  });
});
