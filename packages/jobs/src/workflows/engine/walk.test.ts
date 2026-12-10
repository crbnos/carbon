// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  CURRENT_DEFINITION_FORMAT_VERSION,
  DEFAULT_HANDLE,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import {
  advance,
  alreadyExecuted,
  createWalkState,
  findTriggerNode,
  findTriggerNodeForEvent,
  nextNode,
  outgoing,
  type WalkState
} from "./walk";

const position = { x: 0, y: 0 };

function trigger(id: string): WorkflowNode {
  return {
    id,
    name: id,
    type: "trigger",
    position,
    data: { events: ["purchaseOrder.status.changed"], origin: "Both" }
  };
}

function action(id: string): WorkflowNode {
  return {
    id,
    name: id,
    type: "action",
    position,
    data: { action: "purchaseOrder.release", inputs: {} }
  };
}

function edge(
  source: string,
  sourceHandle: string,
  target: string
): WorkflowEdge {
  return {
    id: `e_${source}_${sourceHandle}_${target}`,
    source,
    sourceHandle,
    target,
    targetHandle: "in"
  };
}

function definition(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[]
): WorkflowDefinition {
  return {
    formatVersion: CURRENT_DEFINITION_FORMAT_VERSION,
    nodes,
    edges
  };
}

/** Runs the walk to completion, taking each node's handle from `handles`. */
function drain(
  state: WalkState,
  def: WorkflowDefinition,
  handles: Record<string, string | null> = {}
): string[] {
  const order: string[] = [];
  let nodeId = nextNode(state);
  while (nodeId !== undefined) {
    if (!alreadyExecuted(state, nodeId)) {
      order.push(nodeId);
      const handle =
        nodeId in handles ? (handles[nodeId] ?? null) : DEFAULT_HANDLE;
      advance(state, def, nodeId, handle);
    }
    nodeId = nextNode(state);
  }
  return order;
}

describe("findTriggerNode", () => {
  it("finds the trigger node", () => {
    const def = definition([action("a"), trigger("t")], []);
    expect(findTriggerNode(def)?.id).toBe("t");
  });
});

describe("outgoing", () => {
  const def = definition(
    [trigger("t"), action("a"), action("b")],
    [edge("t", DEFAULT_HANDLE, "a"), edge("t", "other", "b")]
  );

  it("returns only the targets of the given handle", () => {
    expect(outgoing(def, "t", DEFAULT_HANDLE)).toEqual(["a"]);
    expect(outgoing(def, "t", "other")).toEqual(["b"]);
  });

  it("returns [] for a null handle", () => {
    expect(outgoing(def, "t", null)).toEqual([]);
  });
});

describe("walking", () => {
  it("executes a node reachable from two branches only once", () => {
    const def = definition(
      [trigger("t"), action("a"), action("b"), action("join")],
      [
        edge("t", DEFAULT_HANDLE, "a"),
        edge("t", DEFAULT_HANDLE, "b"),
        edge("a", DEFAULT_HANDLE, "join"),
        edge("b", DEFAULT_HANDLE, "join")
      ]
    );
    const state = createWalkState(def);
    expect(drain(state, def)).toEqual(["a", "b", "join"]);
    expect([...state.executed]).toEqual(["a", "b", "join"]);
    expect(state.sequence).toBe(4);
  });

  it("holds a join back until both branches have settled", () => {
    const def = definition(
      [trigger("t"), action("a"), action("b"), action("join")],
      [
        edge("t", DEFAULT_HANDLE, "a"),
        edge("t", DEFAULT_HANDLE, "b"),
        edge("a", DEFAULT_HANDLE, "join"),
        edge("b", DEFAULT_HANDLE, "join")
      ]
    );
    const state = createWalkState(def);
    expect(alreadyExecuted(state, "join")).toBe(false);

    advance(state, def, nextNode(state) as string, DEFAULT_HANDLE);
    // "a" has run, "b" has not — the join is not ready and is not queued.
    expect(state.frontier).toEqual(["b"]);

    advance(state, def, nextNode(state) as string, DEFAULT_HANDLE);
    expect(state.frontier).toEqual(["join"]);

    expect(nextNode(state)).toBe("join");
    advance(state, def, "join", DEFAULT_HANDLE);
    expect(alreadyExecuted(state, "join")).toBe(true);
    expect(nextNode(state)).toBeUndefined();
  });
});

describe("findTriggerNodeForEvent", () => {
  const t1 = trigger("t1");
  const t2: WorkflowNode = {
    id: "t2",
    name: "t2",
    type: "trigger",
    position,
    data: { events: ["part.created"], origin: "Both" }
  };

  it("falls back to the first trigger when no event matches (scheduled run)", () => {
    const def = definition([t1, t2, action("a")], []);
    expect(findTriggerNodeForEvent(def, "unknown.event")?.id).toBe("t1");
  });
});

describe("createWalkState with triggerNodeId", () => {
  const t1 = trigger("t1");
  const t2: WorkflowNode = {
    id: "t2",
    name: "t2",
    type: "trigger",
    position,
    data: { events: ["part.created"], origin: "Both" }
  };

  it("seeds frontier from the first trigger when no triggerNodeId is passed", () => {
    const def = definition(
      [t1, t2, action("a1"), action("a2")],
      [edge("t1", DEFAULT_HANDLE, "a1"), edge("t2", DEFAULT_HANDLE, "a2")]
    );
    const state = createWalkState(def);
    expect(state.frontier).toEqual(["a1"]);
  });
});
