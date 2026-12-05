// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { gatePages } from "../definition/catalog";
import {
  type WorkflowDefinition,
  workflowDefinitionSchema
} from "../definition/schema";
import { t } from "../definition/types";
import { validateDefinition } from "../definition/validate";
import {
  createWorkflowCatalog,
  getActionRoute,
  integrationStepId
} from "./catalog";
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
  it("answers for a real record event", () => {
    const event = need(
      catalog.getEvent("purchaseOrder.status.changed"),
      "purchaseOrder.status.changed"
    );
    expect(event.id).toBe("purchaseOrder.status.changed");
    expect(event.permission).toBe("purchasing.purchaseOrders");
    expect(event.match).toEqual({
      table: "purchaseOrder",
      operation: "UPDATE",
      field: "status"
    });
    expect(event.outputs).toEqual({
      record: { kind: "entity", of: "purchaseOrder" },
      before: { kind: "entity", of: "purchaseOrder" },
      after: { kind: "entity", of: "purchaseOrder" }
    });
  });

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

  it("answers for a moment, matching on its key", () => {
    const event = need(
      catalog.getEvent("production.jobReleased"),
      "production.jobReleased"
    );
    expect(event.match).toEqual({ moment: "production.jobReleased" });
    expect(event.outputs).toEqual({
      job: { kind: "entity", of: "job" },
      releasedBy: { kind: "entity", of: "user" }
    });
  });

  it("returns undefined for an id it does not know", () => {
    expect(catalog.getEvent("purchaseOrder.ghost.changed")).toBeUndefined();
    expect(catalog.getEntity("ghost")).toBeUndefined();
  });

  it("answers with a generated update action, record input first", () => {
    const action = need(
      catalog.getAction("purchaseOrder.update"),
      "purchaseOrder.update"
    );
    expect(action.inputs.purchaseOrder?.required).toBe(true);
    expect(action.inputs.orderDate?.required).toBe(false);
    expect(action.permission).toEqual({ "purchasing.purchaseOrders": "Edit" });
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

  it("keeps integration steps out of the action catalog entirely", () => {
    const id = "integration.google-calendar.create_google_calendar_event";
    // Not an action at all: an integration step is its own node kind, so nothing on
    // the action path can reach one by accident.
    expect(catalog.getAction(id)).toBeUndefined();
    expect(getActionRoute(id)).toBeUndefined();

    const step = need(catalog.getIntegration(id), id);
    expect(step.piece).toEqual({
      name: "google-calendar",
      action: "create_google_calendar_event"
    });
    expect(step.inputs.connectionId?.required).toBe(true);
  });

  it("builds an integration step id without parsing one", () => {
    expect(
      integrationStepId("google-calendar", "create_google_calendar_event")
    ).toBe("integration.google-calendar.create_google_calendar_event");
  });

  it("answers with an operation and the entity it works on", () => {
    const operation = need(
      catalog.getOperation("job.totalScrapQuantity"),
      "job.totalScrapQuantity"
    );
    expect(operation.entity).toBe("job");
    expect(operation.permission).toEqual({ "production.jobs": "View" });
  });

  it("returns undefined for an action or operation it does not know", () => {
    expect(catalog.getAction("purchaseOrder.teleport")).toBeUndefined();
    expect(catalog.getOperation("job.vibes")).toBeUndefined();
  });

  it("gives every entity View on the page of its table", () => {
    expect(need(catalog.getEntity("job"), "job").permission).toEqual({
      "production.jobs": "View"
    });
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

describe("createWorkflowCatalog — entity properties", () => {
  const purchaseOrder = need(
    catalog.getEntity("purchaseOrder"),
    "purchaseOrder entity"
  );

  it("turns a foreign key into a registry entity ref", () => {
    expect(purchaseOrder.properties.supplierId).toEqual({
      kind: "entity",
      of: "supplier"
    });
    expect(purchaseOrder.properties.assignee).toEqual({
      kind: "entity",
      of: "user"
    });
  });

  it("leaves a foreign key outside the registry as a plain string", () => {
    expect(purchaseOrder.properties.supplierLocationId).toEqual({
      kind: "primitive",
      of: "string"
    });
  });

  it("drops tenancy, extensibility and audit columns", () => {
    expect(purchaseOrder.properties.companyId).toBeUndefined();
    expect(purchaseOrder.properties.customFields).toBeUndefined();
    expect(purchaseOrder.properties.updatedAt).toBeUndefined();
    expect(purchaseOrder.properties.updatedBy).toBeUndefined();
  });

  it("omits a view-only stored total", () => {
    expect(purchaseOrder.properties.orderTotal).toBeUndefined();
  });

  it("describes reference-only entities", () => {
    const user = need(catalog.getEntity("user"), "user entity");
    expect(user.properties.email).toEqual({ kind: "primitive", of: "string" });
    expect(catalog.getEntity("jobOperation")).toMatchObject({
      name: "jobOperation",
      display: ["description"],
      permission: { "production.jobs": "View" },
      properties: { assignee: { kind: "entity", of: "user" } }
    });
    expect(catalog.getEntity("location")).toMatchObject({
      name: "location",
      display: ["name"],
      permission: { "resources.locations": "View" },
      properties: { name: { kind: "primitive", of: "string" } }
    });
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

  it("reports UNKNOWN_VARIABLE for a property the target does not have", () => {
    expect(
      validateDefinition(withPath(["supplierId", "notAColumn"]), catalog).map(
        (issue) => issue.code
      )
    ).toEqual(["UNKNOWN_VARIABLE"]);
  });

  it("accepts a trigger-only workflow on a real moment", () => {
    expect(
      validateDefinition(define([trigger(["production.jobReleased"])]), catalog)
    ).toEqual([]);
  });

  it("rejects a trigger that lists more than one event", () => {
    // A trigger with two events is now invalid — the variables it would expose
    // depend on which event fired, so downstream nodes cannot be typed safely.
    const definition = define(
      [
        trigger(["production.jobReleased", "production.jobHeld"]),
        condition("check", [
          {
            left: ref("trigger", "job", ["status"]),
            operator: "eq",
            right: literal("string", "Ready")
          }
        ])
      ],
      [edge("e1", "trigger", "out", "check")]
    );
    expect(
      validateDefinition(definition, catalog).map((i) => i.code)
    ).toContain("MULTIPLE_TRIGGER_EVENTS");
  });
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

  it("resolves a custom-field trigger through getEvent", () => {
    const event = createWorkflowCatalog().getEvent(
      "salesOrder.customFields.cf_1.changed"
    );
    expect(event?.match).toEqual({
      table: "salesOrder",
      operation: "UPDATE",
      field: "customFields.cf_1"
    });
  });

  it("adds the field to the entity's properties", () => {
    const properties =
      createWorkflowCatalog(overlay).getEntity("salesOrder")?.properties;
    expect(properties?.["customFields.cf_1"]).toEqual(t.string);
    // The shipped columns are still there.
    expect(properties?.status).toEqual(t.string);
  });

  // A customer must not be able to shadow a real column.
  it("lets a generated property win over an overlay one", () => {
    const shadow = {
      ...overlay,
      properties: { salesOrder: { status: t.number } }
    };
    expect(
      createWorkflowCatalog(shadow).getEntity("salesOrder")?.properties.status
    ).toEqual(t.string);
  });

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

  it("returns the customer's own name as the property label", () => {
    const catalog = createWorkflowCatalog(overlay);
    expect(catalog.getPropertyLabel("salesOrder", "customFields.cf_1")).toBe(
      "Rush Reason"
    );
    expect(catalog.getPropertyLabel("salesOrder", "status")).toBeUndefined();
    expect(
      catalog.getInputLabel("salesOrder.update", "customFields.cf_1")
    ).toBe("Rush Reason");
  });

  it("leaves a catalog built with no overlay untouched", () => {
    const bare = createWorkflowCatalog();
    expect(
      bare.getEntity("salesOrder")?.properties["customFields.cf_1"]
    ).toBeUndefined();
    expect(
      bare.getAction("salesOrder.update")?.inputs["customFields.cf_1"]
    ).toBeUndefined();
  });
});
