// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MethodChange } from "../../items.models";
import type { MethodDocument } from "../../items.utils";
import { createMethodEditorStore } from "./store";

const headAt = (revision: number): MethodDocument => ({
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      {
        id: "op10",
        lineageId: "L-op10",
        order: 1,
        description: "Cut",
        makeMethodId: "mm"
      }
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
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {}
  }
});

const rename = (description: string): MethodChange => ({
  op: "update",
  entity: "operation",
  lineageId: "L-op10",
  fields: { description }
});

const fetchMock = vi.fn(
  async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(null, { status: 200 })
);
const savedRevisions = () =>
  fetchMock.mock.calls
    .map(([, init]) => (init as RequestInit | undefined)?.body)
    .filter((body): body is string => typeof body === "string")
    .map((body) => (JSON.parse(body) as { baseRevision: number }).baseRevision);

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("createMethodEditorStore baseRevision", () => {
  const resumed = () =>
    createMethodEditorStore({
      root: headAt(6).root,
      head: headAt(6),
      draft: {
        baseRevision: 5,
        changes: [rename("Laser")],
        baseValues: { "operation:L-op10:description": "Cut" }
      }
    });

  it("keeps a resumed draft's base revision on save and commit until a rebase", async () => {
    const store = resumed();
    expect(store.getState().baseRevision).toBe(5);

    store.getState().apply([rename("Plasma")]);
    await store.getState().flushDraft();
    expect(savedRevisions()).toEqual([5]);
    // The commit sends what the store holds.
    expect(store.getState().baseRevision).toBe(5);

    store.getState().rebase(headAt(7), []);
    expect(store.getState().baseRevision).toBe(7);
    await store.getState().flushDraft();
    expect(savedRevisions()).toEqual([5, 7]);
  });

  it("moves to the head when the changes are discarded or committed", async () => {
    const store = resumed();
    store.getState().discard();
    expect(store.getState().baseRevision).toBe(6);

    store.getState().apply([rename("Plasma")]);
    store.getState().committed(headAt(8));
    expect(store.getState().baseRevision).toBe(8);
  });

  it("starts a new draft on the head", () => {
    const store = createMethodEditorStore({
      root: headAt(6).root,
      head: headAt(6),
      draft: null
    });
    expect(store.getState().baseRevision).toBe(6);
  });
});
