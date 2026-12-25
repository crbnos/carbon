// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { gatePages } from "../definition/catalog";
import {
  type WorkflowDefinition,
  workflowDefinitionSchema
} from "../definition/schema";
import { t } from "../definition/types";
import { validateDefinition } from "../definition/validate";
import { WORKFLOW_ACTIONS } from "./actions";
import { createWorkflowCatalog, getActionRoute } from "./catalog";
import { buildCatalogOverlay } from "./custom-fields";

const catalog = createWorkflowCatalog();

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

function define(nodes: unknown[], edges: unknown[] = []): WorkflowDefinition {
  return workflowDefinitionSchema.parse({ nodes, edges });
}

const trigger = (events: string[]) => ({
  id: "trigger",
  name: "trigger",
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { events }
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

const condition = (id: string, clauses: unknown[]) => ({
  id,
  name: id,
  type: "condition",
  position: { x: 0, y: 0 },
  data: {
    paths: [
      { id: "if", kind: "if", combinator: "and", clauses },
      { id: "otherwise", kind: "else", combinator: "and", clauses: [] }
    ]
  }
});

const edge = (
  id: string,
  source: string,
  sourceHandle: string,
  target: string
) => ({ id, source, sourceHandle, target, targetHandle: "in" });

describe("createWorkflowCatalog — WorkflowCatalog conformance", () => {
  it("answers for created and deleted, and has no generic updated event", () => {
    const lifecycle = (id: string, operation: string) => ({
      id,
      match: { table: "purchaseOrder", operation },
      outputs: { record: { kind: "entity", of: "purchaseOrder" } },
      permission: "purchasing.purchaseOrders"
    });
    expect(catalog.getEvent("purchaseOrder.created")).toEqual(
      lifecycle("purchaseOrder.created", "INSERT")
    );
    expect(catalog.getEvent("purchaseOrder.deleted")).toEqual(
      lifecycle("purchaseOrder.deleted", "DELETE")
    );
    expect(catalog.getEvent("purchaseOrder.updated")).toBeUndefined();
  });

  it("answers for a stock transfer's created, status and assignee events", () => {
    const permission = "inventory.stockTransfers";
    expect(catalog.getEvent("stockTransfer.created")).toMatchObject({
      match: { table: "stockTransfer", operation: "INSERT" },
      permission
    });
    for (const field of ["status", "assignee"]) {
      expect(catalog.getEvent(`stockTransfer.${field}.changed`)).toMatchObject({
        match: { table: "stockTransfer", operation: "UPDATE", field },
        permission
      });
    }
  });

  it("answers for the kanban moment with the transfer and its kanban", () => {
    expect(catalog.getEvent("inventory.kanbanReplenished")).toMatchObject({
      match: { moment: "inventory.kanbanReplenished" },
      outputs: {
        stockTransfer: { kind: "entity", of: "stockTransfer" },
        kanban: { kind: "entity", of: "kanban" }
      },
      permission: "inventory.stockTransfers"
    });
  });

  it("answers with a hand-written action and its route", () => {
    expect(need(catalog.getAction("notify"), "notify").requireOneOf).toEqual([
      ["user", "role"]
    ]);
    expect(getActionRoute("job.create")).toEqual({
      call: "production_insertJob"
    });
    expect(getActionRoute("purchaseOrder.update")).toEqual({
      update: { entity: "purchaseOrder" }
    });
    expect(getActionRoute("ghost")).toBeUndefined();
  });

  it("gives every entity View on the page of its table", () => {
    expect(need(catalog.getEntity("job"), "job").permission).toEqual(
      Permissions.Production.Jobs.View
    );
    expect(
      gatePages(need(catalog.getEntity("item"), "item").permission ?? {})
    ).toEqual([
      "parts.parts",
      "parts.materials",
      "parts.tools",
      "parts.consumables",
      "parts.services"
    ]);
  });
});

describe("validateDefinition against the real catalog", () => {
  // Property paths use column names: record.supplierId.name, not record.supplier.name.
  function withPath(path: string[]): WorkflowDefinition {
    return define(
      [
        trigger(["purchaseOrder.status.changed"]),
        condition("check", [
          {
            left: ref("trigger", "record", path),
            operator: "eq",
            right: literal("string", "Acme")
          }
        ])
      ],
      [edge("e1", "trigger", "out", "check")]
    );
  }

  it("accepts a dotted path through a real foreign key", () => {
    expect(
      validateDefinition(withPath(["supplierId", "name"]), catalog)
    ).toEqual([]);
  });

  // "Did a kanban fire it, and for which item": kanbanId is a composite key the schema does not note.
  it("accepts a stock transfer's path through its kanban to the item", () => {
    const definition = define(
      [
        trigger(["stockTransfer.created"]),
        condition("check", [
          {
            left: ref("trigger", "record", ["kanbanId", "itemId", "name"]),
            operator: "eq",
            right: literal("string", "Bracket")
          }
        ])
      ],
      [edge("e1", "trigger", "out", "check")]
    );
    expect(validateDefinition(definition, catalog)).toEqual([]);
  });

  function refill(action: string, rateField?: string) {
    return define(
      [
        trigger(["stockTransfer.status.changed"]),
        condition("check", [
          {
            left: ref("trigger", "after", ["status"]),
            operator: "eq",
            right: literal("string", "Completed")
          }
        ]),
        {
          id: "refill",
          type: "action",
          name: "refill",
          position: { x: 0, y: 0 },
          data: {
            action,
            inputs: {
              stockTransferId: ref("trigger", "record"),
              jobId: { kind: "literal", type: t.entity("job"), value: "job-1" },
              itemId: {
                kind: "literal",
                type: t.entity("item"),
                value: "item-1"
              },
              ...(rateField ? { rateField: literal("string", rateField) } : {})
            }
          }
        }
      ],
      [
        edge("e1", "trigger", "out", "check"),
        edge("e2", "check", "if", "refill")
      ]
    );
  }

  it.each([
    ["job.consumePreviousBatch", "production_consumePreviousBatch", false],
    [
      "job.recalculateConsumptionRate",
      "production_recalculateConsumptionRate",
      true
    ]
  ] as const)(
    "%s checks both permissions and validates the daily rate field on refill",
    (id, call, rateRequired) => {
      expect(WORKFLOW_ACTIONS[id]).toMatchObject({
        call,
        batchable: false,
        inputs: {
          stockTransferId: { type: t.entity("stockTransfer"), required: true },
          rateField: {
            required: rateRequired,
            options: { provider: "job.numericFields" }
          }
        }
      });
      const action = need(catalog.getAction(id), id);
      expect(action.permission).toEqual(
        Permissions.all(
          Permissions.Production.Jobs.Edit,
          Permissions.Inventory.StockTransfers.View
        )
      );
      expect(action.outputs.record).toEqual(t.entity("job"));
      expect(getActionRoute(id)).toEqual({ call });
      expect(validateDefinition(refill(id, "field-1"), catalog)).toEqual([]);
      const issues = validateDefinition(refill(id), catalog);
      expect(
        issues.map(({ code, nodeId, field }) => ({ code, nodeId, field }))
      ).toEqual(
        rateRequired
          ? [{ code: "MISSING_INPUT", nodeId: "refill", field: "rateField" }]
          : []
      );
    }
  );
});

describe("the per-company overlay", () => {
  const overlay = buildCatalogOverlay([
    {
      table: "salesOrder",
      id: "cf_1",
      name: "Rush Reason",
      dataTypeId: 3,
      listOptions: ["Low", "High"],
      active: true
    }
  ]);

  it("adds the field to the entity's properties", () => {
    const properties =
      createWorkflowCatalog(overlay).getEntity("salesOrder")?.properties;
    expect(properties?.["customFields.cf_1"]).toEqual(t.string);
    // The shipped columns are still there.
    expect(properties?.status).toEqual(t.string);
  });

  // A customer must not be able to shadow a real column.
  it("returns the field's options from getEnum", () => {
    expect(
      createWorkflowCatalog(overlay).getEnum("salesOrder", "customFields.cf_1")
    ).toEqual(["Low", "High"]);
  });

  it("adds the field to the entity's update action", () => {
    const inputs =
      createWorkflowCatalog(overlay).getAction("salesOrder.update")?.inputs;
    expect(inputs?.["customFields.cf_1"]).toEqual({
      type: t.string,
      required: false,
      choices: ["Low", "High"]
    });
    expect(inputs?.salesOrder).toEqual({
      type: { kind: "entity", of: "salesOrder" },
      required: true
    });
  });
});
