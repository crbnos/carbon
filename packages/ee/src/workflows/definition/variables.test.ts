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
});
