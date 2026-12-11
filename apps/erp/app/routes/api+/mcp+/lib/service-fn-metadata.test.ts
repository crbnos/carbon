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

  // A View gate lets anyone who sees a record comment on it; the comment is
  // still a write, and a READ tool may run with no one asked.
  it("publishes a write gated on View alone as WRITE when tagged @mcp write", () => {
    const write = (permission: string) =>
      published({ name: "insertComment", tag: "@mcp write", permission })[0]
        ?.classification;
    expect(write(`{ "production.jobs": "View" }`)).toBe("WRITE");
    expect(write(`{ "production.jobs": "Full" }`)).toBe("DESTRUCTIVE");
  });

  it("refuses a function named as a write that would publish as READ", () => {
    const view = `{ "production.jobs": "View" }`;
    for (const name of ["insertComment", "upsertNote", "deleteNote"]) {
      expect(() => published({ name, permission: view })).toThrow(
        "named as a write but gated on View alone"
      );
    }
    expect(
      published({ name: "insertionReport", permission: view })[0]
        ?.classification
    ).toBe("READ");
    expect(
      published({ name: "updateRun", tag: "@mcp read", permission: view })[0]
        ?.classification
    ).toBe("READ");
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
