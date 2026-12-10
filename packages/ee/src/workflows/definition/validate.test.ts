// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { createFixtureCatalog, type WorkflowCatalog } from "./catalog";
import { type WorkflowDefinition, workflowDefinitionSchema } from "./schema";
import { referenceIssues, validateDefinition } from "./validate";

const catalog = createFixtureCatalog();

function define(nodes: unknown[], edges: unknown[] = []): WorkflowDefinition {
  return workflowDefinitionSchema.parse({ nodes, edges });
}

const codes = (definition: unknown, against: WorkflowCatalog = catalog) =>
  validateDefinition(definition, against).map((issue) => issue.code);

/** Code and field of every issue, for cases where the field is the point. */
const issuesAt = (definition: unknown, against: WorkflowCatalog = catalog) =>
  validateDefinition(definition, against).map(({ code, field }) => ({
    code,
    field
  }));

// --- node and value builders -------------------------------------------------

type Node = { id: string; type: string } & Record<string, unknown>;

const node = (type: string, id: string, data: Record<string, unknown>) => ({
  id,
  name: id,
  type,
  position: { x: 0, y: 0 },
  data
});

const trigger = (data: Record<string, unknown> = {}) =>
  node("trigger", "trigger", {
    events: ["purchaseOrder.status.changed"],
    ...data
  });

const secondTrigger = (data: Record<string, unknown> = {}) =>
  node("trigger", "trigger2", {
    events: ["purchaseOrder.status.changed"],
    ...data
  });

const action = (id: string, data: Record<string, unknown> = {}) =>
  node("action", id, { action: "createIssue", inputs: {}, ...data });

const condition = (id: string, paths: unknown[]) =>
  node("condition", id, { paths });

const lookup = (
  id: string,
  entity: string,
  returns: "one" | "list",
  match: unknown[] = []
) => node("lookup", id, { entity, returns, match });

const filter = (id: string, data: Record<string, unknown>) =>
  node("filter", id, data);

const ifPath = (id: string, clauses: unknown[]) => ({
  id,
  kind: "if",
  clauses
});

const ref = (nodeId: string, output: string, path: string[] = []) => ({
  kind: "ref" as const,
  nodeId,
  output,
  path
});

const literal = (of: string, value: unknown) => ({
  kind: "literal" as const,
  type: { kind: "primitive" as const, of },
  value
});

const item = (path: string[] = []) => ({ kind: "item" as const, path });

const edge = (
  id: string,
  source: string,
  sourceHandle: string,
  target: string
) => ({ id, source, sourceHandle, target, targetHandle: "in" });

const EXIT_HANDLE: Record<string, string> = {
  trigger: "out",
  compute: "out",
  filter: "out",
  lookup: "success",
  action: "success"
};

/** The trigger, then each step wired to the next on its default exit. */
function wired(...steps: Node[]): WorkflowDefinition {
  const chain: Node[] = [trigger(), ...steps];
  return define(
    chain,
    steps.map((step, i) => {
      const from = chain[i] as Node;
      return edge(
        `e${i + 1}`,
        from.id,
        EXIT_HANDLE[from.type] ?? "out",
        step.id
      );
    })
  );
}

/** "When a purchase order over $10,000 is sent, tell the buyer's manager." */
function purchaseOrderWorkflow(
  overClause: Record<string, unknown> = {
    left: ref("trigger", "purchaseOrder", ["amount"]),
    operator: "gt",
    right: literal("number", 10000)
  }
): WorkflowDefinition {
  return define(
    [
      trigger(),
      condition("check", [
        { id: "over", kind: "if", combinator: "and", clauses: [overClause] },
        { id: "otherwise", kind: "else", combinator: "and", clauses: [] }
      ]),
      action("notify", {
        action: "notify",
        inputs: {
          recipient: ref("trigger", "purchaseOrder", ["assignee", "manager"]),
          message: literal("string", "This order is over $10,000.")
        }
      })
    ],
    [
      edge("e1", "trigger", "out", "check"),
      edge("e2", "check", "over", "notify")
    ]
  );
}

// --- tests --------------------------------------------------------------------

describe("shape", () => {
  it("rejects two nodes sharing an id", () => {
    expect(codes(define([trigger(), trigger()]))).toContain(
      "MALFORMED_DEFINITION"
    );
  });

  it("reports DUPLICATE_NODE_NAME on both nodes sharing a name", () => {
    const definition = define(
      [
        trigger(),
        { ...condition("cond_a", [ifPath("p1", [])]), name: "shared" },
        { ...action("cond_b"), name: "shared" }
      ],
      [
        edge("e1", "trigger", "out", "cond_a"),
        edge("e2", "trigger", "out", "cond_b")
      ]
    );
    expect(codes(definition)).toEqual([
      "DUPLICATE_NODE_NAME",
      "DUPLICATE_NODE_NAME"
    ]);
  });

  // A definition that skipped the schema is parsed first; a bad value fails it.
  it.each([
    [
      "a literal whose value contradicts its declared type",
      action("a", {
        inputs: {
          title: {
            kind: "literal",
            type: { kind: "primitive", of: "string" },
            value: { not: "a string" }
          }
        }
      })
    ],
    [
      "an operator outside the shared vocabulary",
      condition("a", [
        ifPath("p1", [
          {
            left: ref("trigger", "purchaseOrder", ["status"]),
            operator: "banana",
            right: literal("string", "Sent")
          }
        ])
      ])
    ]
  ])("rejects %s as MALFORMED_DEFINITION", (_, step) => {
    const definition = {
      formatVersion: 1,
      nodes: [trigger(), step],
      edges: [edge("e1", "trigger", "out", "a")]
    };
    expect(codes(definition)).toEqual(["MALFORMED_DEFINITION"]);
  });
});

describe("trigger", () => {
  const daily = { freq: "Daily", hour: 9, minute: 0, tz: "America/Chicago" };

  it("accepts two triggers watching different events", () => {
    expect(
      codes(define([trigger(), secondTrigger({ events: ["part.created"] })]))
    ).toEqual([]);
  });

  it("reports CONFLICTING_TRIGGER for a schedule alongside another trigger", () => {
    expect(
      codes(define([trigger({ events: [], schedule: daily }), secondTrigger()]))
    ).toEqual(["CONFLICTING_TRIGGER"]);
  });

  it("reports CONFLICTING_TRIGGER for both events and a schedule", () => {
    expect(codes(define([trigger({ schedule: daily })]))).toEqual([
      "CONFLICTING_TRIGGER"
    ]);
  });
});

describe("edges", () => {
  it("reports UNKNOWN_HANDLE for a condition path the node does not declare", () => {
    const definition = define(
      [trigger(), condition("c1", [ifPath("p1", [])]), action("a1")],
      [edge("e1", "trigger", "out", "c1"), edge("e2", "c1", "p2", "a1")]
    );
    const issues = validateDefinition(definition, catalog);
    expect(issues.map(({ code, edgeId }) => ({ code, edgeId }))).toEqual([
      { code: "UNKNOWN_HANDLE", edgeId: "e2" }
    ]);
  });
});

describe("graph", () => {
  const cycle = (a1: Node) =>
    define(
      [trigger(), a1, action("a2")],
      [
        edge("e1", "trigger", "out", "a1"),
        edge("e2", "a1", "success", "a2"),
        edge("e3", "a2", "success", "a1")
      ]
    );

  it("referenceIssues reports a broken variable a cycle would hide", () => {
    // `validateDefinition` stops at the cycle and never looks at values.
    const definition = cycle(
      action("a1", { inputs: { title: ref("ghost", "result") } })
    );
    expect(codes(definition)).toEqual(["CYCLE"]);
    expect(referenceIssues(definition, catalog).map((i) => i.code)).toEqual([
      "UNKNOWN_VARIABLE"
    ]);
  });

  it("referenceIssues says nothing about a definition it cannot read", () => {
    expect(referenceIssues({ nodes: "not a list" }, catalog)).toEqual([]);
  });

  // A step parked on the canvas is not part of the workflow; the engine never runs it.
  // An action with no inputs is reported only where the workflow reaches it.
  it("checks a step only a second trigger feeds", () => {
    const definition = define(
      [trigger(), secondTrigger({ events: ["part.created"] }), action("a1")],
      [edge("e1", "trigger2", "out", "a1")]
    );
    expect(codes(definition)).toEqual(["MISSING_INPUT"]);
  });
});

describe("references", () => {
  it("accepts a property path through two entities", () => {
    expect(codes(purchaseOrderWorkflow())).toEqual([]);
  });
});

describe("types", () => {
  // A whole record reads as its readable id ("…for PO000123"), which a
  // notification body turns into a link. A LIST of records still does not.
  it.each([
    [
      "an operator that does not fit the type",
      ["status"],
      literal("string", "Sent"),
      "paths.p1.clauses.0.operator"
    ],
    [
      "two sides of a clause that differ",
      ["amount"],
      literal("string", "lots"),
      "paths.p1.clauses.0.right"
    ]
  ])("reports TYPE_MISMATCH for %s", (_, path, right, field) => {
    const definition = wired(
      condition("check", [
        ifPath("p1", [
          { left: ref("trigger", "purchaseOrder", path), operator: "gt", right }
        ])
      ])
    );
    expect(issuesAt(definition)).toEqual([{ code: "TYPE_MISMATCH", field }]);
  });

  it("reports TYPE_MISMATCH when a filter's source is not a list", () => {
    const definition = wired(
      lookup("find", "part", "one"),
      filter("f1", { source: ref("find", "result"), clauses: [] })
    );
    expect(issuesAt(definition)).toEqual([
      { code: "TYPE_MISMATCH", field: "source" }
    ]);
  });
});

describe("configuration", () => {
  it("reports UNKNOWN_EVENT for an event the catalog does not know", () => {
    expect(codes(define([trigger({ events: ["part.exploded"] })]))).toEqual([
      "UNKNOWN_EVENT"
    ]);
  });

  it("reports UNKNOWN_OPERATION for an operation the catalog does not know", () => {
    expect(
      codes(
        wired(node("compute", "c1", { operation: "job.vibes", inputs: {} }))
      )
    ).toEqual(["UNKNOWN_OPERATION"]);
  });

  it.each([
    [
      "UNKNOWN_INPUT",
      "a property the record has not got",
      { field: "colour", operator: "eq", value: literal("string", "red") },
      "match.0.field"
    ],
    [
      "TYPE_MISMATCH",
      "a property against the wrong type",
      { field: "name", operator: "eq", value: literal("number", 7) },
      "match.0.value"
    ]
  ])("reports %s for a lookup matching on %s", (code, _, match, field) => {
    expect(issuesAt(wired(lookup("l1", "part", "one", [match])))).toEqual([
      { code, field }
    ]);
  });

  it("accepts a lookup matching a real property at a matching type", () => {
    const match = {
      field: "name",
      operator: "eq",
      value: literal("string", "Bolt")
    };
    expect(codes(wired(lookup("l1", "part", "one", [match])))).toEqual([]);
  });

  it("does not check a lookup's enum match when the catalog carries no enums", () => {
    const match = {
      field: "status",
      operator: "eq",
      value: literal("string", "InvalidStatus")
    };
    const definition = wired(lookup("l1", "purchaseOrder", "one", [match]));
    expect(
      codes(definition, createFixtureCatalog({ omitEnums: true }))
    ).not.toContain("INCOMPLETE_CONFIG");
  });

  const alert = (inputs: Record<string, unknown>) =>
    wired(action("a1", { action: "alertSomeone", inputs }));

  const channels = (value: string[]) => ({
    kind: "literal",
    type: { kind: "list", of: { kind: "primitive", of: "string" } },
    value
  });

  it.each([
    ["one input of a required group", { role: literal("string", "Buyer") }],
    [
      "an in-list literal for a choices input",
      { role: literal("string", "Manager") }
    ],
    [
      "a multi-select whose members are all offered",
      {
        role: literal("string", "Manager"),
        channels: channels(["inApp", "slack"])
      }
    ],
    // A variable's value is unknown until the run, so there is nothing to check.
    [
      "a ref for a choices input",
      { role: ref("trigger", "purchaseOrder", ["status"]) }
    ]
  ])("accepts %s", (_, inputs) => {
    expect(codes(alert(inputs))).toEqual([]);
  });

  it.each([
    [
      "an out-of-list literal for a choices input",
      { role: literal("string", "CEO") },
      "inputs.role"
    ],
    [
      "a member of a multi-select that is not offered",
      {
        role: literal("string", "Manager"),
        channels: channels(["inApp", "carrier-pigeon"])
      },
      "inputs.channels"
    ]
  ])("reports INCOMPLETE_CONFIG for %s", (_, inputs, field) => {
    expect(issuesAt(alert(inputs))).toContainEqual({
      code: "INCOMPLETE_CONFIG",
      field
    });
  });

  it("reports INCOMPLETE_CONFIG for an action with nothing chosen", () => {
    expect(issuesAt(wired(action("a1", { action: "" })))).toEqual([
      { code: "INCOMPLETE_CONFIG", field: "action" }
    ]);
  });

  it("reports INCOMPLETE_CONFIG for an if branch with nothing to check", () => {
    expect(codes(wired(condition("check", [ifPath("p1", [])])))).toEqual([
      "INCOMPLETE_CONFIG"
    ]);
  });
});

// A draft is saved as-is, so these shapes reach the validator. Each must parse
// (so autosave never fails) and block publishing (so no half-filled node runs).
describe("half-filled drafts", () => {
  it.each([
    [
      "a condition clause with no right-hand side",
      purchaseOrderWorkflow({
        left: ref("trigger", "purchaseOrder", ["amount"]),
        operator: "gt"
      }),
      "paths.over.clauses.0.right"
    ],
    [
      "a lookup match with a blank field",
      wired(lookup("l1", "part", "one", [{ field: "", operator: "eq" }])),
      "match.0.field"
    ],
    [
      "a lookup match with a named field but no value",
      wired(lookup("l1", "part", "one", [{ field: "name", operator: "eq" }])),
      "match.0.value"
    ]
  ])("parses %s, but blocks publishing", (_, definition, field) => {
    expect(workflowDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(issuesAt(definition)).toEqual([
      { code: "INCOMPLETE_CONFIG", field }
    ]);
  });
});

describe("the current item", () => {
  const overTen = {
    left: item(["unitPrice"]),
    operator: "gt",
    right: literal("number", 10)
  };

  const filterOn = (clauses: unknown[]) =>
    wired(
      lookup("find", "part", "list"),
      filter("f1", { source: ref("find", "result"), clauses })
    );

  // A chained data node scopes "the current item" per CARD: a filter card after a
  // pluck loops over the plucked values, not the node's source — and the ref's
  // `card` id is what layer 5 resolves it by.
  const chainOn = (clauses: unknown[]) =>
    define(
      [
        trigger(),
        lookup("find", "part", "list"),
        {
          id: "f1",
          name: "f1",
          type: "filter",
          position: { x: 0, y: 0 },
          data: {
            source: ref("find", "result"),
            clauses: [],
            operations: [
              { id: "c1", operation: "pluck", field: "name" },
              { id: "c2", operation: "filter", clauses }
            ]
          }
        }
      ],
      [
        edge("e1", "trigger", "out", "find"),
        edge("e2", "find", "success", "f1")
      ]
    );

  it("reports a property the card's items do not have", () => {
    // The plucked values are strings; `unitPrice` was the SOURCE's property.
    const definition = chainOn([
      {
        left: { kind: "item", path: ["unitPrice"], card: "c2" },
        operator: "gt",
        right: literal("number", 10)
      }
    ]);
    expect(codes(definition)).toContain("UNKNOWN_VARIABLE");
  });

  // The runtime hands each card its own item, so a ref naming another looping
  // card would be typed against one list and run against another.
  // ITEM_OUTSIDE_LOOP is suppressed when a deeper cause exists.
  it("reports only UNKNOWN_ENTITY when the list's record type is gone", () => {
    const thin = createFixtureCatalog({ omitEntities: ["part"] });
    expect(codes(filterOn([overTen]), thin)).toEqual(["UNKNOWN_ENTITY"]);
  });
});

describe("the catalog is injected, not baked in", () => {
  it("reports exactly one UNKNOWN_ACTION, on the step, when notify is missing", () => {
    const thin = createFixtureCatalog({ omitActions: ["notify"] });
    const issues = validateDefinition(purchaseOrderWorkflow(), thin);
    expect(issues.map(({ code, nodeId }) => ({ code, nodeId }))).toEqual([
      { code: "UNKNOWN_ACTION", nodeId: "notify" }
    ]);
  });

  it("reports UNKNOWN_EVENT when the trigger's event is missing", () => {
    const thin = createFixtureCatalog({
      omitEvents: ["purchaseOrder.status.changed"]
    });
    expect(codes(purchaseOrderWorkflow(), thin)).toEqual(["UNKNOWN_EVENT"]);
  });
});
