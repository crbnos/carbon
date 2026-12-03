// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { openInMemoryProgram } from "../../../../../../../scripts/lib/program";
import { buildServiceFnTools } from "../../../../../../../scripts/lib/service-fn-metadata";

// A stand-in for defineServiceFn: the reader keys on the call's name and reads
// the schemas from the leaf's TYPE, so only the signature matters here.
const HELPER = `
type Result<T> = { data: T; error: null } | { data: null; error: { message: string } };
export declare function defineServiceFn<I, R>(definition: {
  publish?: unknown;
  title?: unknown;
  description?: unknown;
  input: unknown;
  permission: unknown;
  run(ctx: unknown, input: I): Promise<R>;
}): (ctx: unknown, input: I) => Promise<Result<R>>;
`;

function toolsFor(files: Record<string, string>) {
  using open = openInMemoryProgram(
    { "/m/helper.ts": HELPER, ...files },
    "/m/router.ts"
  );
  return buildServiceFnTools(open.program, "/m/router.ts");
}

const PRODUCTION = `
import { defineServiceFn } from "./helper";

export const cancelJob = defineServiceFn({
  publish: true,
  title: "Cancel a job",
  description: "Returns the picked material first.",
  input: null,
  permission: { "production.jobs": "Edit" },
  async run(_ctx, input: { jobId: string; reason?: string }) {
    return { jobId: input.jobId };
  }
});

export const deleteJob = defineServiceFn({
  publish: "destructive",
  title: "Delete a job",
  input: null,
  permission: { "production.jobs": "Edit", "inventory.quantities": "Edit" },
  async run(_ctx, input: { jobId: string }) {
    return null;
  }
});

/** Re-plan an item. Not published. */
export const replan = defineServiceFn({
  input: null,
  permission: "system",
  async run(_ctx, input: { itemId: string }) {
    return null;
  }
});
`;

const ROUTER = `
import * as production from "./production";
export const router = { production };
`;

/** The tools of one published function; a test names what differs. */
const published = ({
  title = "Post a run",
  publish = "true",
  permission = `{ "production.jobs": "Edit" }`,
  schema = "null",
  input = "{ id: string }",
  result = "null",
  before = "",
  files = {}
}: Partial<
  Record<
    | "title"
    | "publish"
    | "permission"
    | "schema"
    | "input"
    | "result"
    | "before",
    string
  >
> & { files?: Record<string, string> }) =>
  toolsFor({
    ...files,
    "/m/production.ts": `
import { defineServiceFn } from "./helper";
${before}
export const postRun = defineServiceFn({
  publish: ${publish},
  title: ${JSON.stringify(title)},
  input: ${schema},
  permission: ${permission},
  async run(_ctx, input: ${input}) {
    return ${result};
  }
});`,
    "/m/router.ts": ROUTER
  });

describe("buildServiceFnTools", () => {
  const tools = toolsFor({
    "/m/production.ts": PRODUCTION,
    "/m/router.ts": ROUTER
  });
  const cancel = tools.find((tool) => tool.name === "production_cancelJob");

  it("publishes only the leaves with `publish`, named module_function", () => {
    expect(tools.map((tool) => tool.name)).toEqual([
      "production_cancelJob",
      "production_deleteJob"
    ]);
    expect(cancel?.serviceFn).toEqual({ path: ["production", "cancelJob"] });
  });

  it("refuses a server file that exports anything but service functions", () => {
    expect(() =>
      toolsFor({
        "/m/production.ts": `${PRODUCTION}\nexport function helper() {}`,
        "/m/router.ts": ROUTER
      })
    ).toThrow(/export helper is not a defineServiceFn/);
  });

  it("takes the title and the description from the definition", () => {
    expect(cancel?.title).toBe("Cancel a job");
    expect(cancel?.description).toBe(
      "Cancel a job.\n\nReturns the picked material first."
    );
  });

  it("reads the input from the type: optional fields are not required and not null", () => {
    expect(cancel?.schema).toEqual({
      type: "object",
      properties: { jobId: { type: "string" }, reason: { type: "string" } },
      required: ["jobId"]
    });
    expect(cancel?.responseSchema).toMatchObject({
      properties: { jobId: { type: "string" } }
    });
  });

  it("lists null among a nullable enum's values, so the input validator takes null", () => {
    const [sampling] = published({
      input: `{ level: "II" | "I" | null; mode: "A" | "B" }`
    });
    expect(sampling?.schema).toEqual({
      type: "object",
      properties: {
        level: { type: ["string", "null"], enum: ["I", "II", null] },
        mode: { type: "string", enum: ["A", "B"] }
      },
      required: ["level", "mode"]
    });
  });

  it("publishes a gate of one module by its page, and of several by every page", () => {
    // A level lists every action it holds; a gate of one page names it.
    expect(cancel?.permission).toEqual({
      module: "production",
      page: "production.jobs",
      actions: ["view", "create", "update"]
    });
    expect(cancel?.classification).toBe("WRITE");
    const remove = tools.find((tool) => tool.name === "production_deleteJob");
    expect(remove?.permission).toEqual({
      module: null,
      actions: ["view", "create", "update"],
      allOf: [
        { page: "inventory.quantities", level: "Edit" },
        { page: "production.jobs", level: "Edit" }
      ]
    });
    expect(remove?.classification).toBe("DESTRUCTIVE");
  });

  it("publishes a paged result as a list the function pages", () => {
    const [jobs] = published({
      permission: `{ "production.jobs": "View" }`,
      result: `{ rows: [{ id: "j1" }], count: 1 as number | null }`
    });
    expect(jobs?.paginates).toBe(true);
    expect(jobs?.responseSchema).toMatchObject({
      type: "array",
      items: { properties: { id: { type: "string" } } }
    });
  });

  it("refuses a paged result whose rows are not a list", () => {
    expect(() =>
      published({
        permission: `{ "production.jobs": "View" }`,
        result: `{ rows: { id: "j1" }, count: 1 as number | null }`
      })
    ).toThrow("a paged result's rows must be a list");
  });

  it('refuses publish "read" on a function whose permission names a write', () => {
    const read = (permission: string) =>
      published({ publish: `"read"`, permission });
    expect(() => read(`{ "settings.apiKeys": "Edit" }`)).toThrow(
      'publish "read" on a permission that requires create, update'
    );
    expect(read(`{ "settings.apiKeys": "View" }`)[0]?.classification).toBe(
      "READ"
    );
  });

  it("refuses a title that was cut off", () => {
    const tool = (title: string) =>
      published({
        title,
        publish: `"read"`,
        permission: `{ "production.jobs": "View" }`
      });
    expect(() => tool("Get the job and the operations it…")).toThrow(
      "the title is cut off"
    );
    expect(() => tool("Get the job (with its `operations")).toThrow(
      "the title is cut off"
    );
    expect(tool("Get the job (with its `operations`)")[0]?.title).toBe(
      "Get the job (with its `operations`)"
    );
  });

  it("reads a permission named by a constant", () => {
    const [recost] = published({
      before: `const recostPermission = { "accounting.reporting": "Edit" } as const;`,
      permission: "recostPermission"
    });
    expect(recost?.permission).toEqual({
      module: "accounting",
      page: "accounting.reporting",
      actions: ["view", "create", "update"]
    });
  });

  const gated = (permission: string) =>
    published({ permission, input: "{ type: string }" });

  it("refuses a page the registry does not have, and a level that is not one", () => {
    expect(() => gated(`{ production: "Edit" }`)).toThrow(
      "permission names a page of the registry"
    );
    expect(() => gated(`{ update: "production" }`)).toThrow(
      "permission names a page of the registry"
    );
    expect(() => gated(`{ "production.jobs": "update" }`)).toThrow(
      "permission.production.jobs must be one of View, Create, Edit, Full"
    );
    expect(() => gated(`{ "production.jobs": "None" }`)).toThrow(
      "must be one of View, Create, Edit, Full"
    );
  });

  it("publishes a keyed rule as every page and action its rules name", () => {
    const [run] = gated(
      `{ by: "type", rules: { revenue: { "accounting.revenueRecognition": "Create" }, lease: { "accounting.leases": "Edit" } } }`
    );
    expect(run?.permission).toEqual({
      module: "accounting",
      actions: ["view", "create", "update"]
    });
    const [split] = gated(
      `{ by: "type", rules: { a: { "accounting.leases": "View" }, b: { "sales.quotes": "View" } } }`
    );
    expect(split?.permission).toEqual({ module: null, actions: [] });
    expect(() => gated(`{ by: "type", rules: { a: "system" } }`)).toThrow(
      "a published keyed permission names a literal page gate"
    );
  });

  // A row rule comes from a helper call: the reader takes the pages from
  // the call's TYPE, as `rowRule` (`@carbon/api/permissions`) types it.
  const ITEM_RULE = `
declare function itemRule<const L extends string>(level: L): {
  row: {
    id: "itemId";
    from: string;
    cases: { column: string; then: { "parts.tools": L } | { "parts.parts": L } }[];
  };
};`;

  it("publishes a row rule as one of its pages, and what picks it", () => {
    const [run] = published({
      before: ITEM_RULE,
      permission: `itemRule("Edit")`,
      input: "{ itemId: string }"
    });
    expect(run?.permission).toEqual({
      module: "parts",
      actions: ["view", "create", "update"],
      oneOf: {
        pages: ["parts.parts", "parts.tools"],
        level: "Edit",
        by: ["item.type"]
      }
    });
    expect(run?.classification).toBe("WRITE");
  });

  it("publishes an anyOf read as the pages it widens to, picked by nothing", () => {
    const [list] = gated(
      `{ anyOf: [{ "parts.tools": "View" }, { "parts.parts": "View" }] } as const`
    );
    // Item pages share one table, so a read on either is a read on Parts.
    const parts = [
      "parts.parts",
      "parts.materials",
      "parts.tools",
      "parts.consumables",
      "parts.services",
      "parts.changeNotices",
      "parts.changeNoticeTypes",
      "parts.changeNoticeActions",
      "parts.dimensions",
      "parts.finishes",
      "parts.grades",
      "parts.shapes",
      "parts.substances",
      "parts.types",
      "parts.itemGroups",
      "parts.units"
    ];
    expect(list?.permission).toEqual({
      module: "parts",
      actions: ["view"],
      oneOf: { pages: parts, level: "View", by: [] }
    });
    expect(list?.classification).toBe("READ");
  });

  it("refuses an anyOf rule whose pages have different levels", () => {
    expect(() =>
      gated(
        `{ anyOf: [{ "parts.tools": "View" }, { "parts.parts": "Edit" }] } as const`
      )
    ).toThrow("a published anyOf rule names its pages at one level");
  });

  it("reads a field's .describe() from a literal or a const string, imported or not", () => {
    const [rename] = published({
      files: {
        "/m/notes.ts": `export const nameNote = "Suppliers see it.";`
      },
      before: `import { nameNote } from "./notes";
const codeNote = "Printed on labels.";
let loose = "Not a const.";`,
      schema: `z.object({
    name: z.string().describe(nameNote),
    code: z.string().describe(codeNote),
    title: z.string().describe("Shown in lists."),
    other: z.string().describe(loose)
  })`,
      input: "{ name: string; code: string; title: string; other: string }"
    });
    expect(rename?.schema).toMatchObject({
      properties: {
        name: { type: "string", description: "Suppliers see it." },
        code: { type: "string", description: "Printed on labels." },
        title: { type: "string", description: "Shown in lists." },
        other: { type: "string" }
      }
    });
    expect(
      (rename?.schema as { properties: Record<string, object> }).properties
        .other
    ).not.toHaveProperty("description");
  });

  it("refuses a leftover @mcp tag", () => {
    const tagged = PRODUCTION.replace(
      "export const cancelJob = defineServiceFn({",
      "/** Cancel a job.\n *\n * @mcp\n */\nexport const cancelJob = defineServiceFn({"
    );
    expect(() =>
      toolsFor({ "/m/production.ts": tagged, "/m/router.ts": ROUTER })
    ).toThrow("@mcp is no longer read");
  });

  it("refuses to publish a system-only function", () => {
    const withSystem = PRODUCTION.replace(
      "export const replan = defineServiceFn({",
      'export const replan = defineServiceFn({\n  publish: true,\n  title: "Re-plan an item",'
    );
    expect(() =>
      toolsFor({ "/m/production.ts": withSystem, "/m/router.ts": ROUTER })
    ).toThrow("names its permission");
  });
});
