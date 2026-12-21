// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { pagesOf } from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { openInMemoryProgram } from "../../../../../../../scripts/lib/program";
import { buildServiceFnTools } from "../../../../../../../scripts/lib/service-fn-metadata";

// A stand-in for defineServiceFn: the reader keys on the call's name and reads
// the schemas from the leaf's TYPE, so only the signature matters here.
const HELPER = `
type Result<T> = { data: T; error: null } | { data: null; error: { message: string } };
export declare function defineServiceFn<I, R>(definition: {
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

/**
 * Cancel a job.
 *
 * @remarks
 * Returns the picked material first.
 *
 * @mcp
 */
export const cancelJob = defineServiceFn({
  input: null,
  permission: { "production.jobs": "Edit" },
  async run(_ctx, input: { jobId: string; reason?: string }) {
    return { jobId: input.jobId };
  }
});

/**
 * Delete a job.
 *
 * @mcp destructive
 */
export const deleteJob = defineServiceFn({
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
  name = "postRun",
  summary = "Post a run.",
  tag = "@mcp",
  permission = `{ "production.jobs": "Edit" }`,
  schema = "null",
  input = "{ id: string }",
  result = "null",
  before = "",
  files = {}
}: Partial<
  Record<
    | "name"
    | "summary"
    | "tag"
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
/**
 * ${summary}
 *
 * ${tag}
 */
export const ${name} = defineServiceFn({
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

  it("publishes only the leaves tagged @mcp, named module_function", () => {
    expect(tools.map((tool) => tool.name)).toEqual([
      "production_cancelJob",
      "production_deleteJob"
    ]);
    expect(cancel?.serviceFn).toEqual({ path: ["production", "cancelJob"] });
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

  it("publishes every page of a gate of two pages in one module", () => {
    // Any one page of the module is refused: both are needed.
    const [ledger] = published({
      permission: `{ "production.jobs": "View", "production.batches": "View" }`
    });
    expect(ledger?.permission).toEqual({
      module: "production",
      actions: ["view"],
      allOf: [
        { page: "production.jobs", level: "View" },
        { page: "production.batches", level: "View" }
      ]
    });
  });

  // Its pages are the registry's, not the call's TYPE, so the reader calls it.
  it("publishes a table's read gate as the pages RLS reads it on", () => {
    const [locations] = published({
      name: "getLocations",
      before: `declare function tableReadGate(table: string): unknown;`,
      permission: `tableReadGate("customerLocation")`
    });
    expect(locations?.permission).toEqual({
      module: null,
      actions: [],
      oneOf: {
        pages: ["invoicing.salesInvoices", ...pagesOf("sales")],
        level: "View",
        by: []
      }
    });
  });

  it("publishes a paged result as a list the function pages", () => {
    const [jobs] = published({
      name: "getRuns",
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
        name: "getRuns",
        permission: `{ "production.jobs": "View" }`,
        result: `{ rows: { id: "j1" }, count: 1 as number | null }`
      })
    ).toThrow("a paged result's rows must be a list");
  });

  it("refuses @mcp read on a function whose permission names a write", () => {
    const read = (permission: string) =>
      published({ tag: "@mcp read", permission });
    expect(() => read(`{ "settings.apiKeys": "Edit" }`)).toThrow(
      "@mcp read on a function whose permission names create, update"
    );
    expect(read(`{ "settings.apiKeys": "View" }`)[0]?.classification).toBe(
      "READ"
    );
  });

  // A READ tool may run with no one asked, and a View gate lets anyone who
  // sees a record comment on it, so the gate alone never makes a READ.
  it("publishes a function gated on View alone as READ only when its name says it reads", () => {
    const view = `{ "production.jobs": "View" }`;
    const classify = (name: string, tag = "@mcp") =>
      published({ name, tag, permission: view })[0]?.classification;
    for (const name of [
      "getRun",
      "listRuns",
      "searchRuns",
      "checkRunDate",
      "previewRunPosting",
      "suggestRunCodes",
      "expandRunIds"
    ]) {
      expect(classify(name)).toBe("READ");
    }
    for (const name of [
      "insertComment",
      "setWatch",
      "approveRun",
      "logRunNote",
      "getter",
      "runReport"
    ]) {
      expect(classify(name)).toBe("WRITE");
    }
    expect(classify("runReport", "@mcp read")).toBe("READ");
  });

  it("publishes a read-named write gated on View alone as WRITE when tagged @mcp write", () => {
    const write = (permission: string) =>
      published({ name: "getOrCreateWatch", tag: "@mcp write", permission })[0]
        ?.classification;
    expect(write(`{ "production.jobs": "View" }`)).toBe("WRITE");
    expect(write(`{ "production.jobs": "Full" }`)).toBe("DESTRUCTIVE");
  });

  // A row rule comes from a helper call: the reader takes the pages from
  // the call's TYPE, as `rowRule` (`@carbon/api/permissions`) types it.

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
});
