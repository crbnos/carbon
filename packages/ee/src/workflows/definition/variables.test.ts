// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { createFixtureCatalog } from "./catalog";
import { type WorkflowDefinition, workflowDefinitionSchema } from "./schema";
import { availableVariables, variablesFromHandle } from "./variables";

const catalog = createFixtureCatalog();

function define(nodes: unknown[], edges: unknown[] = []): WorkflowDefinition {
  return workflowDefinitionSchema.parse({ nodes, edges });
}

const trigger = (data: Record<string, unknown> = {}) => ({
  id: "trigger",
  name: "trigger",
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { events: ["purchaseOrder.status.changed"], ...data }
});

const action = (id: string, data: Record<string, unknown> = {}) => ({
  id,
  name: id,
  type: "action",
  position: { x: 0, y: 0 },
  data: { action: "createIssue", inputs: {}, ...data }
});

const lookup = (
  id: string,
  entity: string,
  returns: "one" | "list" = "one"
) => ({
  id,
  name: id,
  type: "lookup",
  position: { x: 0, y: 0 },
  data: { entity, returns, match: [] }
});

const condition = (id: string, paths: unknown[]) => ({
  id,
  name: id,
  type: "condition",
  position: { x: 0, y: 0 },
  data: { paths }
});

const edge = (
  id: string,
  source: string,
  sourceHandle: string,
  target: string
) => ({ id, source, sourceHandle, target, targetHandle: "in" });

/** What is offered: `node.output`, with a "?" when some path skips the node. */
const offered = (variables: ReturnType<typeof availableVariables>) =>
  variables
    .map((v) => `${v.nodeId}.${v.output}${v.guaranteed ? "" : "?"}`)
    .sort();

const TRIGGER = ["trigger.before", "trigger.purchaseOrder"];

describe("availableVariables", () => {
  it("offers every step before the node, guaranteed when all paths take it", () => {
    const definition = define(
      [trigger(), lookup("lkp", "part", "one"), action("act")],
      [edge("e1", "trigger", "out", "lkp"), edge("e2", "lkp", "success", "act")]
    );

    const variables = availableVariables(definition, "act", catalog);
    expect(offered(variables)).toEqual(["lkp.result", ...TRIGGER]);
    expect(variables.find((v) => v.nodeId === "lkp")?.type).toEqual({
      kind: "entity",
      of: "part"
    });
  });

  it("marks a node on one branch as not guaranteed at the reconverge point", () => {
    // trigger → condition(yes) → lookup → action
    //                    (no) → action
    const definition = define(
      [
        trigger(),
        condition("cond", [
          { id: "yes", kind: "if", clauses: [] },
          { id: "no", kind: "else", clauses: [] }
        ]),
        lookup("lkp_a", "part", "one"),
        action("act")
      ],
      [
        edge("e1", "trigger", "out", "cond"),
        edge("e2", "cond", "yes", "lkp_a"),
        edge("e3", "cond", "no", "act"),
        edge("e4", "lkp_a", "success", "act")
      ]
    );

    expect(offered(availableVariables(definition, "act", catalog))).toEqual([
      "lkp_a.result?",
      ...TRIGGER
    ]);
  });

  it("never offers a node its own outputs or a downstream node's outputs", () => {
    const definition = define(
      [
        trigger(),
        action("action1", { action: "createIssue", inputs: {} }),
        action("action2", { action: "updatePart", inputs: {} })
      ],
      [
        edge("e1", "trigger", "out", "action1"),
        edge("e2", "action1", "success", "action2")
      ]
    );

    expect(offered(availableVariables(definition, "action1", catalog))).toEqual(
      TRIGGER
    );
    expect(offered(availableVariables(definition, "action2", catalog))).toEqual(
      ["action1.issue", ...TRIGGER]
    );
  });

  it("returns no variables when the trigger event is unknown in the catalog", () => {
    const thinCatalog = createFixtureCatalog({
      omitEvents: ["purchaseOrder.status.changed"]
    });
    const definition = define(
      [trigger(), action("act")],
      [edge("e1", "trigger", "out", "act")]
    );

    expect(availableVariables(definition, "act", thinCatalog)).toEqual([]);
  });
});

describe("multiple triggers", () => {
  // t1 watches purchaseOrder.status.changed, t2 watches part.created
  const t1 = trigger();
  const t2 = {
    ...trigger(),
    id: "trigger2",
    name: "trigger2",
    data: { events: ["part.created"] }
  };

  it("offers both when both can reach the node, neither guaranteed", () => {
    const definition = define(
      [t1, t2, action("act")],
      [
        edge("e1", "trigger", "out", "act"),
        edge("e2", "trigger2", "out", "act")
      ]
    );
    expect(offered(availableVariables(definition, "act", catalog))).toEqual([
      "trigger.before?",
      "trigger.purchaseOrder?",
      "trigger2.part?"
    ]);
  });

  it("marks the only reachable trigger guaranteed and excludes the other", () => {
    const definition = define(
      [t1, t2, action("act1"), action("act2")],
      [
        edge("e1", "trigger", "out", "act1"),
        edge("e2", "trigger2", "out", "act2")
      ]
    );
    expect(offered(availableVariables(definition, "act1", catalog))).toEqual(
      TRIGGER
    );
  });
});

describe("variablesFromHandle", () => {
  it("includes the node's own outputs, unlike the view from that node", () => {
    const definition = define(
      [trigger(), lookup("lkp", "part", "one")],
      [edge("e1", "trigger", "out", "lkp")]
    );

    expect(offered(availableVariables(definition, "lkp", catalog))).toEqual(
      TRIGGER
    );
    expect(
      offered(variablesFromHandle(definition, "lkp", "success", catalog))
    ).toEqual(["lkp.result", ...TRIGGER]);
  });

  it("hides what only the other branch of a condition produces", () => {
    const definition = define(
      [
        trigger(),
        condition("cond", [
          { id: "yes", kind: "if", combinator: "and", clauses: [] },
          { id: "no", kind: "else", combinator: "and", clauses: [] }
        ]),
        lookup("lkp_a", "part", "one"),
        action("act")
      ],
      [
        edge("e1", "trigger", "out", "cond"),
        edge("e2", "cond", "yes", "lkp_a"),
        edge("e3", "cond", "no", "act")
      ]
    );

    expect(
      offered(variablesFromHandle(definition, "cond", "no", catalog))
    ).toEqual(TRIGGER);
  });
});
