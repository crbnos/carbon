// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import swaggerDocsSchema from "@carbon/database/swagger-docs-schema";
import { describe, expect, it } from "vitest";
import type { EventPermission } from "../definition/catalog";
import type { ActionInputLike } from "./actions";
import { WORKFLOW_ACTIONS } from "./actions";
import type {
  MomentDeclarationLike,
  RegistryEntry,
  SwaggerSchema
} from "./build";
import { buildCatalog, validateCatalogInputs } from "./build";
import { WORKFLOW_ENTITY_REGISTRY } from "./entities";
import { WORKFLOW_MOMENTS } from "./moments";
import { WORKFLOW_OPERATIONS } from "./operations";

const text = { format: "text", type: "string" };

/** Indexed reads are `| undefined` under noUncheckedIndexedAccess. */
function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

const schema: SwaggerSchema = {
  definitions: {
    order: {
      properties: {
        id: text,
        orderId: text,
        jobReadableId: text,
        status: { enum: ["Draft", "Sent"], type: "string" },
        supplierId: text,
        buyerId: {
          type: "string",
          format: "text",
          description: "<fk table='person' column='id'/>"
        },
        vendorId: {
          type: "string",
          format: "text",
          description: "<fk table='vendorTable' column='id'/>"
        },
        orderDate: { format: "date", type: "string" },
        createdAt: { format: "timestamp with time zone", type: "string" },
        total: { format: "numeric", type: "number" },
        revision: { format: "integer", type: "integer" },
        approved: { format: "boolean", type: "boolean" },
        tags: { format: "text[]", type: "array", items: { type: "string" } },
        config: { format: "jsonb" },
        companyId: text,
        customFields: { format: "jsonb" },
        updatedAt: { format: "timestamp with time zone", type: "string" },
        updatedBy: text,
        embedding: text
      }
    },
    person: { properties: { id: text, email: text } },
    vendorTable: { properties: { id: text, name: text } }
  }
};

const registry: Record<string, RegistryEntry> = {
  order: {
    table: "order",
    label: "Order",
    watch: {
      status: { label: "status" },
      supplierId: { label: "supplier", ref: "person" },
      buyerId: { label: "buyer" }
    }
  },
  person: { table: "person", label: "Person" }
};

/** The fake tables are on no page of the access registry: each event checks this one. */
const testPages = (table: string): EventPermission =>
  table === "order" ? "purchasing.purchaseOrders" : "users.accounts";

const moments: Record<string, MomentDeclarationLike> = {
  "order.approved": {
    label: "An order is approved",
    table: "order",
    outputs: {
      order: { kind: "entity", of: "order" },
      approvedBy: { kind: "entity", of: "person" }
    }
  }
};

describe("buildCatalog — record events", () => {
  const built = buildCatalog(registry, moments, {}, {}, schema, testPages);
  const ev = (id: string) => need(built.events[id], id);

  it("carries the INSERT, DELETE and UPDATE match shapes", () => {
    expect(ev("order.created").match).toEqual({
      table: "order",
      operation: "INSERT"
    });
    expect(ev("order.deleted").match).toEqual({
      table: "order",
      operation: "DELETE"
    });
    expect(ev("order.status.changed").match).toEqual({
      table: "order",
      operation: "UPDATE",
      field: "status"
    });
  });
});

describe("buildCatalog — labels", () => {
  const built = buildCatalog(registry, moments, {}, {}, schema, testPages);

  it("sentence-cases a hand-written column label", () => {
    // supplierId is in `watch` with label "supplier"
    expect(built.labels["entity.order.supplierId"]).toBe("Supplier");
    expect(built.labels["entity.order.status"]).toBe("Status");
  });

  // "Order" alone reads as the order record, not its number.
  it("names a record's own number after the record, with ID", () => {
    expect(built.labels["entity.order.orderId"]).toBe("Order ID");
    expect(built.labels["entity.order.jobReadableId"]).toBe("Job ID");
  });
});

describe("buildCatalog — moments", () => {
  it("throws when a label is blank", () => {
    expect(() =>
      buildCatalog(
        registry,
        {
          "order.shipped": {
            label: "   ",
            table: "order",
            outputs: {}
          }
        },
        {},
        {},
        schema,
        testPages
      )
    ).toThrow(/has no label/);
  });
});

describe("buildCatalog — entity properties", () => {
  const built = buildCatalog(registry, moments, {}, {}, schema, testPages);

  it("throws when a declared ref disagrees with the schema's foreign key", () => {
    expect(() =>
      buildCatalog(
        {
          ...registry,
          order: {
            table: "order",
            label: "Order",
            watch: { buyerId: { label: "buyer", ref: "order" } }
          }
        },
        {},
        {},
        {},
        schema,
        testPages
      )
    ).toThrow(/foreign key points at "person"/);
  });

  it("types an unwatched column from its declared ref", () => {
    const built = buildCatalog(
      {
        ...registry,
        order: { ...registry.order!, refs: { supplierId: "person" } }
      },
      {},
      {},
      {},
      schema,
      testPages
    );
    expect(built.entities.order?.supplierId).toEqual({
      kind: "entity",
      of: "person"
    });
  });

  it("rejects an unwatched ref on a missing column or one the schema already notes", () => {
    const problems = validateCatalogInputs(
      {
        ...registry,
        order: {
          ...registry.order!,
          refs: { ghostId: "person", buyerId: "person", approved: "ghost" }
        }
      },
      {},
      {},
      {},
      schema
    );
    expect(problems).toEqual([
      expect.stringMatching(/"ghostId", which is not a property/),
      expect.stringMatching(/"buyerId", which already has a foreign key note/),
      expect.stringMatching(
        /"ghost" on column "approved", which is not a registry entity/
      )
    ]);
  });

  it("throws when a declared ref is not a registry entity", () => {
    expect(() =>
      buildCatalog(
        {
          ...registry,
          order: {
            table: "order",
            label: "Order",
            watch: { status: { label: "status", ref: "ghost" } }
          }
        },
        {},
        {},
        {},
        schema,
        testPages
      )
    ).toThrow(/not a registry entity/);
  });

  it("throws when an entity names a table outside the schema", () => {
    expect(() =>
      buildCatalog(
        { ghost: { table: "ghostTable", label: "Ghost" } },
        {},
        {},
        {},
        schema,
        testPages
      )
    ).toThrow(/not in the database schema/);
  });

  it("collects enum values for a column that declares them", () => {
    expect(built.enums.order?.status).toEqual(["Draft", "Sent"]);
  });
});

describe("validateCatalogInputs", () => {
  it("collects every problem instead of stopping at the first", () => {
    const problems = validateCatalogInputs(
      {
        order: {
          table: "order",
          label: "Order",
          watch: {
            ghostOne: { label: "one" },
            ghostTwo: { label: "two" },
            updatedAt: { label: "updated" }
          }
        }
      },
      {
        "order.x": {
          label: "",
          table: "order",
          outputs: { who: { kind: "entity", of: "nobody" } }
        }
      },
      {},
      {},
      schema
    );
    expect(problems).toHaveLength(5);
    expect(problems.join("\n")).toMatch(/ghostOne/);
    expect(problems.join("\n")).toMatch(/ghostTwo/);
    expect(problems.join("\n")).toMatch(/has no label/);
    expect(problems.join("\n")).toMatch(/names entity "nobody"/);
  });

  it("refuses a record-typed input on an action and on an integration step", () => {
    const recordType = {
      kind: "record" as const,
      fields: { summary: { kind: "primitive" as const, of: "string" as const } }
    };
    const problems = validateCatalogInputs(
      {},
      {},
      {
        notify: {
          label: "Notify",
          permission: Permissions.Users.Accounts.View,
          call: "notify",
          inputs: {
            payload: { type: recordType, required: true, label: "Payload" }
          },
          outputs: {},
          batchable: false
        }
      },
      {},
      schema,
      {
        "integration.x.y": {
          label: "X: Y",
          permission: Permissions.Workflows.Workflows.Edit,
          // A LIST of objects is refused for the same reason a single one is.
          inputs: {
            rows: {
              type: { kind: "list", of: recordType },
              required: false,
              label: "Rows"
            }
          },
          outputs: {},
          batchable: false,
          piece: { name: "x", action: "y", label: "X" }
        }
      }
    );
    expect(problems).toEqual([
      "notify.payload is an object, which cannot be filled in by a person.",
      "integration.x.y.rows is an object, which cannot be filled in by a person."
    ]);
  });

  it("rejects a writable column that does not exist on the table", () => {
    const problems = validateCatalogInputs(
      {
        order: {
          table: "order",
          label: "Order",
          write: { ghostWrite: { label: "ghost" } }
        }
      },
      {},
      {},
      {},
      schema
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /declares writable column "ghostWrite", which does not exist/
    );
  });

  it("rejects a writable column a workflow may never set", () => {
    const problems = validateCatalogInputs(
      {
        order: {
          table: "order",
          label: "Order",
          write: { companyId: { label: "company" } }
        }
      },
      {},
      {},
      {},
      schema
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/which a workflow may never set/);
  });

  it("rejects a writable ref that disagrees with the schema's foreign key", () => {
    const problems = validateCatalogInputs(
      {
        order: {
          table: "order",
          label: "Order",
          write: { buyerId: { label: "buyer", ref: "order" } }
        },
        person: { table: "person", label: "Person" }
      },
      {},
      {},
      {},
      schema
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/its foreign key points at "person"/);
  });

  it("rejects a template input typed as a non-string", () => {
    const problems = validateCatalogInputs(
      registry,
      {},
      {
        "order.archive": {
          label: "Archive an order",
          permission: Permissions.Purchasing.PurchaseOrders.Edit,
          call: "purchasing_archiveOrder",
          inputs: {
            score: {
              type: { kind: "primitive", of: "number" },
              required: false,
              label: "score",
              template: true
            }
          },
          outputs: {},
          batchable: false
        }
      },
      {},
      schema
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/is a template but is not a string/);
  });

  // Malformed on purpose — the point of each case is a declaration the check must refuse.
  const multi = (input: Record<string, unknown>) =>
    validateCatalogInputs(
      registry,
      {},
      {
        "order.archive": {
          label: "Archive an order",
          permission: Permissions.Purchasing.PurchaseOrders.Edit,
          call: "purchasing_archiveOrder",
          inputs: {
            channels: input as unknown as ActionInputLike
          },
          outputs: {},
          batchable: false
        }
      },
      {},
      schema
    );

  const LIST_OF_TEXT = {
    kind: "list",
    of: { kind: "primitive", of: "string" }
  } as const;

  it.each([
    [
      "a fixed set of values on a list of anything but text",
      {
        type: { kind: "list", of: { kind: "primitive", of: "number" } },
        choices: ["inApp"]
      },
      /is not a list of text/
    ],
    [
      "a default that is not one of a multi-select's values",
      {
        type: LIST_OF_TEXT,
        choices: ["inApp", "email"],
        defaultValue: ["inApp", "carrier-pigeon"]
      },
      /"carrier-pigeon", which is not one/
    ],
    [
      "a single default on a multi-select",
      {
        type: LIST_OF_TEXT,
        choices: ["inApp", "email"],
        defaultValue: "inApp"
      },
      /defaults to one value but holds a set/
    ],
    [
      "a set of defaults on an input that holds one value",
      {
        type: { kind: "primitive", of: "string" },
        choices: ["inApp", "email"],
        defaultValue: ["inApp"]
      },
      /defaults to a set of values but only holds one/
    ]
  ])("rejects %s", (_, input, problem) => {
    const problems = multi({ required: false, label: "channels", ...input });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(problem);
  });

  const gated = (
    showWhen: { input: string; equals: readonly string[] },
    methodChoices?: readonly string[]
  ) =>
    validateCatalogInputs(
      registry,
      {},
      {
        "order.archive": {
          label: "Archive an order",
          permission: Permissions.Purchasing.PurchaseOrders.Edit,
          call: "purchasing_archiveOrder",
          inputs: {
            method: {
              type: { kind: "primitive", of: "string" },
              required: false,
              label: "method",
              ...(methodChoices ? { choices: methodChoices } : {})
            },
            body: {
              type: { kind: "primitive", of: "string" },
              required: false,
              label: "body",
              showWhen
            }
          },
          outputs: {},
          batchable: false
        }
      },
      {},
      schema
    );

  it.each<
    [string, { input: string; equals: string[] }, string[] | undefined, RegExp]
  >([
    [
      "naming an input the action does not have",
      { input: "verb", equals: ["POST"] },
      ["POST"],
      /not an input of "order.archive"/
    ],
    [
      "against an input with no fixed set of values",
      { input: "method", equals: ["POST"] },
      undefined,
      /has no fixed set of values/
    ],
    [
      "expecting a value the gating input cannot hold",
      { input: "method", equals: ["TRACE"] },
      ["POST"],
      /which is not one of its values/
    ]
  ])("rejects a showWhen %s", (_, showWhen, methodChoices, problem) => {
    const problems = gated(showWhen, methodChoices);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(problem);
  });
});

describe("buildCatalog — the real hand-written inputs", () => {
  const built = buildCatalog(
    WORKFLOW_ENTITY_REGISTRY,
    WORKFLOW_MOMENTS,
    WORKFLOW_ACTIONS,
    WORKFLOW_OPERATIONS,
    swaggerDocsSchema as SwaggerSchema
  );

  it("sets template: true on inputs marked as templates", () => {
    expect(built.actions.notify?.inputs.subject?.template).toBe(true);
    expect(built.actions.notify?.inputs.message?.template).toBe(true);
    expect(built.actions.webhook?.inputs.body?.template).toBe(true);
  });
});

describe("buildCatalog — enums from real schema", () => {
  const built = buildCatalog(
    WORKFLOW_ENTITY_REGISTRY,
    WORKFLOW_MOMENTS,
    WORKFLOW_ACTIONS,
    WORKFLOW_OPERATIONS,
    swaggerDocsSchema as SwaggerSchema
  );

  it("checks the page of the event's table: a moment's own table, any item page for an item", () => {
    expect(built.events["purchaseOrder.status.changed"]?.permission).toBe(
      "purchasing.purchaseOrders"
    );
    expect(built.events["inventory.receiptPosted"]?.permission).toBe(
      "inventory.receipts"
    );
    expect(built.events["item.created"]?.permission).toEqual([
      "parts.parts",
      "parts.materials",
      "parts.tools",
      "parts.consumables",
      "parts.services"
    ]);
  });
});

describe("buildCatalog — actions and operations", () => {
  const writeRegistry: Record<string, RegistryEntry> = {
    ...registry,
    order: {
      ...need(registry.order, "order"),
      write: {
        status: { label: "status" },
        orderDate: { label: "order date" },
        buyerId: { label: "buyer" }
      }
    }
  };

  it("expands a write allowlist into one update action", () => {
    const built = buildCatalog(writeRegistry, {}, {}, {}, schema, testPages);
    const action = need(built.actions["order.update"], "order.update");

    expect(Object.keys(action.inputs).sort()).toEqual([
      "buyerId",
      "order",
      "orderDate",
      "status"
    ]);
    expect(action.inputs.order?.required).toBe(true);
    expect(action.inputs.status?.required).toBe(false);
    expect(action.inputs.buyerId?.type).toEqual({
      kind: "entity",
      of: "person"
    });
    expect(action.update).toEqual({ entity: "order" });
    expect(action.permission).toEqual(
      Permissions.Purchasing.PurchaseOrders.Edit
    );
    expect(built.labels["order.update"]).toBe("Update an order");
  });

  it("generates no update action for an entity with no write allowlist", () => {
    const built = buildCatalog(registry, {}, {}, {}, schema, testPages);
    expect(built.actions["order.update"]).toBeUndefined();
  });

  it("throws when a hand-written action collides with a generated one", () => {
    expect(() =>
      buildCatalog(
        writeRegistry,
        {},
        {
          "order.update": {
            label: "Update an order by hand",
            permission: Permissions.Purchasing.PurchaseOrders.Edit,
            inputs: {},
            outputs: {},
            batchable: false,
            call: "purchasing_upsertPurchaseOrder"
          }
        },
        {},
        schema,
        testPages
      )
    ).toThrow(/declared by hand and also generated/);
  });

  it("reports a hand-written action with no implementation route", () => {
    const problems = validateCatalogInputs(
      registry,
      {},
      {
        "order.archive": {
          label: "Archive an order",
          permission: Permissions.Purchasing.PurchaseOrders.Edit,
          inputs: {},
          outputs: {},
          batchable: false
        }
      },
      {},
      schema
    );
    expect(problems).toEqual([
      'Action "order.archive" has no implementation route.'
    ]);
  });

  it("reports an operation naming an entity outside the registry", () => {
    const problems = validateCatalogInputs(
      registry,
      {},
      {},
      {
        "carrier.total": {
          label: "Total",
          entity: "carrier",
          inputs: {},
          output: { kind: "primitive", of: "number" }
        }
      },
      schema
    );
    expect(problems).toEqual([
      'Operation "carrier.total" names entity "carrier", which is not in the registry.'
    ]);
  });
});
