// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildOperationCatalog,
  classify,
  inputJsonSchema,
  publishedPermission
} from "./catalog.server";
import { defineServiceFn } from "./service-fn.server";

const noop = async () => ({ ok: true });

const sales = {
  getCustomers: defineServiceFn({
    publish: true,
    title: "Get customers",
    description: "Every customer of the company.",
    input: z.looseObject({
      search: z.string().optional().describe("Matches the name"),
      limit: z.number().int().optional(),
      offset: z.number().int().optional()
    }),
    permission: { "sales.customers": "View" },
    run: noop
  }),
  deleteQuote: defineServiceFn({
    publish: true,
    title: "Delete a quote.",
    input: z.object({ id: z.string() }),
    permission: { "sales.quotes": "Full" },
    run: noop
  }),
  closeQuote: defineServiceFn({
    publish: "destructive",
    title: "Close a quote",
    input: z.object({ id: z.string() }),
    permission: { "sales.quotes": "Edit" },
    run: noop
  }),
  getMyAccount: defineServiceFn({
    publish: "read",
    title: "Get the caller's account",
    input: z.object({}),
    permission: "employee",
    run: noop
  }),
  convertQuote: defineServiceFn({
    publish: true,
    title: "Convert a quote",
    input: z.object({ id: z.string(), notes: z.string().default("") }),
    permission: { "sales.quotes": "Edit", "production.jobs": "Create" },
    run: noop
  }),
  internalOnly: defineServiceFn({
    input: z.object({}),
    permission: { "sales.quotes": "Edit" },
    run: noop
  }),
  SomeType: undefined as unknown
};

describe("buildOperationCatalog", () => {
  const catalog = buildOperationCatalog(
    { sales },
    { sales_getCustomers: { paginates: true } }
  );
  const byName = new Map(catalog.map((op) => [op.name, op]));

  it("publishes only the functions with `publish`, named module_const", () => {
    expect([...byName.keys()]).toEqual([
      "sales_getCustomers",
      "sales_deleteQuote",
      "sales_closeQuote",
      "sales_getMyAccount",
      "sales_convertQuote"
    ]);
    expect(byName.get("sales_getCustomers")?.serviceFn.path).toEqual([
      "sales",
      "getCustomers"
    ]);
    expect(byName.get("sales_getCustomers")?.fn).toBe(sales.getCustomers);
  });

  it("classifies from the permission, with the two overrides", () => {
    expect(byName.get("sales_getCustomers")?.classification).toBe("READ");
    expect(byName.get("sales_deleteQuote")?.classification).toBe("DESTRUCTIVE");
    expect(byName.get("sales_closeQuote")?.classification).toBe("DESTRUCTIVE");
    expect(byName.get("sales_getMyAccount")?.classification).toBe("READ");
    expect(byName.get("sales_convertQuote")?.classification).toBe("WRITE");
  });

  it("publishes a page gate as the generator does: its page, a widened read, every page across modules", () => {
    expect(byName.get("sales_closeQuote")?.permission).toEqual({
      module: "sales",
      page: "sales.quotes",
      actions: ["view", "create", "update"]
    });
    // A one-page View widens to every page whose rows the read may show.
    expect(byName.get("sales_getCustomers")?.permission).toMatchObject({
      module: null,
      actions: [],
      oneOf: { level: "View", by: [] }
    });
    expect(byName.get("sales_getMyAccount")?.permission).toEqual({
      module: null,
      actions: []
    });
    expect(byName.get("sales_convertQuote")?.permission).toEqual({
      module: null,
      actions: ["view", "create", "update"],
      allOf: [
        { page: "production.jobs", level: "Create" },
        { page: "sales.quotes", level: "Edit" }
      ]
    });
  });

  it("writes the description as the title sentence then the prose", () => {
    expect(byName.get("sales_getCustomers")?.description).toBe(
      "Get customers.\n\nEvery customer of the company."
    );
    expect(byName.get("sales_deleteQuote")?.title).toBe("Delete a quote.");
    expect(byName.get("sales_deleteQuote")?.description).toBe(
      "Delete a quote."
    );
  });

  it("derives the input schema from the validator, lazily", () => {
    const loose = byName.get("sales_getCustomers")?.schema;
    expect(loose).toMatchObject({
      type: "object",
      properties: {
        search: { type: "string", description: "Matches the name" }
      }
    });
    expect(loose).toHaveProperty("additionalProperties");
    expect(loose).not.toHaveProperty("$schema");
    // A paged loose read also takes the list filters and sorts.
    expect(loose?.properties).toHaveProperty("filters.items.required", [
      "column",
      "operator",
      "value"
    ]);
    expect(loose?.properties).toHaveProperty("sorts.items.required", [
      "sortBy",
      "sortAsc"
    ]);
    const strict = byName.get("sales_convertQuote")?.schema;
    expect(strict).not.toHaveProperty("additionalProperties");
    // A defaulted field is not required of the caller.
    expect(strict?.required).toEqual(["id"]);
  });
});

describe("refusals", () => {
  it("needs a title", () => {
    const untitled = defineServiceFn({
      publish: true,
      title: "  ",
      input: z.object({}),
      permission: { "sales.customers": "View" },
      run: noop
    });
    expect(() => buildOperationCatalog({ sales: { untitled } })).toThrow(
      /needs a title/
    );
  });

  it("refuses a system permission, an empty keyed one, and a non-page key", () => {
    expect(() => publishedPermission("x", "system")).toThrow(
      /names its permission/
    );
    expect(() => publishedPermission("x", { by: "table", rules: {} })).toThrow(
      /a page gate for every value/
    );
    expect(() => publishedPermission("x", { view: "sales" })).toThrow(
      /a page of the registry/
    );
  });

  it("refuses a read that writes", () => {
    expect(() => classify("x", "read", ["view", "update"])).toThrow(
      /requires update/
    );
  });
});

describe("inputJsonSchema", () => {
  it("marks optional and defaulted fields as not required and keeps enums", () => {
    const schema = inputJsonSchema(
      z.object({
        id: z.string(),
        status: z.enum(["Draft", "Open"]).optional(),
        qty: z.number().default(1)
      })
    );
    expect(schema.required).toEqual(["id"]);
    expect(schema).toMatchObject({
      properties: { status: { enum: ["Draft", "Open"] } }
    });
  });
});

describe("buildOperationCatalog: generated facts", () => {
  const customerRow = z
    .object({ id: z.string(), name: z.string(), notes: z.string().nullable() })
    .meta({ table: "customer" });
  const paging = z.looseObject({
    limit: z.number().int().optional(),
    offset: z.number().int().optional()
  });
  const registry = {
    sales: {
      getCustomers: defineServiceFn({
        publish: true,
        title: "Get customers",
        input: paging,
        permission: { "sales.customers": "View" },
        run: noop
      }),
      resolvePriceList: defineServiceFn({
        publish: true,
        title: "Resolve a price list",
        input: paging,
        permission: { "sales.customers": "View" },
        run: noop
      }),
      getCustomer: defineServiceFn({
        publish: true,
        title: "Get a customer",
        input: z.object({ id: z.string().describe("The customer") }),
        permission: { "sales.customers": "View" },
        run: noop
      })
    }
  };
  const byName = new Map(
    buildOperationCatalog(registry, {
      sales_getCustomers: {
        paginates: true,
        output: () => z.array(customerRow.pick({ id: true, name: true }))
      },
      sales_getCustomer: {
        lookups: { id: ["sales_getCustomers"] },
        output: () => customerRow.nullable()
      }
    }).map((op) => [op.name, op])
  );

  it("publishes the generated output as the response schema, without source meta", () => {
    expect(byName.get("sales_getCustomer")?.responseSchema).toEqual({
      anyOf: [
        {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            notes: { type: ["string", "null"] }
          },
          required: ["id", "name", "notes"]
        },
        { type: "null" }
      ]
    });
    expect(
      byName.get("sales_resolvePriceList")?.responseSchema
    ).toBeUndefined();
  });

  it("pages only what the facts say pages, whatever the input takes", () => {
    expect(byName.get("sales_getCustomers")?.paginates).toBe(true);
    // `limit` and `offset` in the input do not make a paged list.
    expect(byName.get("sales_resolvePriceList")?.paginates).toBe(false);
    expect(byName.get("sales_getCustomers")?.schema).toMatchObject({
      properties: { filters: { type: "array" }, sorts: { type: "array" } }
    });
    expect(
      byName.get("sales_resolvePriceList")?.schema.properties
    ).not.toHaveProperty("filters");
  });

  it("names the list an id input comes from on the field", () => {
    expect(byName.get("sales_getCustomer")?.lookups).toEqual({
      id: ["sales_getCustomers"]
    });
    expect(byName.get("sales_getCustomer")?.schema).toMatchObject({
      properties: {
        id: { description: "The customer. See sales_getCustomers." }
      }
    });
  });
});
