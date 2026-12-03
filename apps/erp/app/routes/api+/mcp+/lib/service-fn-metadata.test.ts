// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { outputSource } from "../../../../../../../scripts/lib/output-schemas";
import { openInMemoryProgram } from "../../../../../../../scripts/lib/program";
import {
  leafRule,
  reflectOperations,
  routerLeaves
} from "../../../../../../../scripts/lib/service-fn-metadata";

// A stand-in for defineServiceFn: the reader keys on the call's name and reads
// the schemas from the leaf's TYPE, so only the signature matters here.
const HELPER = `
type Result<T> = { data: T; error: null } | { data: null; error: { message: string } };
export declare function defineServiceFn<I, R, const P>(definition: {
  publish?: unknown;
  title?: unknown;
  input: unknown;
  permission: P;
  run(ctx: unknown, input: I): Promise<R>;
}): (ctx: unknown, input: I) => Promise<Result<R>>;
`;

const ROUTER = `
import * as production from "./production";
export const router = { production };
`;

function reflect(production: string) {
  using open = openInMemoryProgram(
    {
      "/m/helper.ts": HELPER,
      "/m/production.ts": production,
      "/m/router.ts": ROUTER
    },
    "/m/router.ts"
  );
  return reflectOperations(open.program, "/m/router.ts");
}

/** One published function; a test names what differs. */
const fn = ({
  publish = "true",
  permission = `{ "production.jobs": "Edit" }`,
  input = "{ id: string }",
  result = "null",
  before = ""
}: Partial<
  Record<"publish" | "permission" | "input" | "result" | "before", string>
>) => `
import { defineServiceFn } from "./helper";
${before}
export const postRun = defineServiceFn({
  publish: ${publish},
  title: "Post a run",
  input: null,
  permission: ${permission},
  async run(_ctx, input: ${input}) {
    return ${result};
  }
});`;

/** The permission rule the generator reads off the type. */
function ruleOf(permission: string, before = "") {
  using open = openInMemoryProgram(
    {
      "/m/helper.ts": HELPER,
      "/m/production.ts": fn({ permission, before }),
      "/m/router.ts": ROUTER
    },
    "/m/router.ts"
  );
  const [leaf] = routerLeaves(open.program, "/m/router.ts");
  return leafRule(open.program, leaf!);
}

describe("reflectOperations", () => {
  it("reflects only the leaves with `publish`, named module_function", () => {
    const ops = reflect(`${fn({})}
export const replan = defineServiceFn({
  input: null,
  permission: "system",
  async run(_ctx, input: { itemId: string }) { return null; }
});`);
    expect(ops.map((op) => op.name)).toEqual(["production_postRun"]);
  });

  it("refuses a server file that exports anything but service functions", () => {
    expect(() => reflect(`${fn({})}\nexport function helper() {}`)).toThrow(
      /export helper is not a defineServiceFn/
    );
  });

  it("reflects what run returns, and a paged result as a list the function pages", () => {
    const [job] = reflect(fn({ result: `{ jobId: "j1" }` }));
    expect(job?.paginates).toBe(false);
    expect(job?.responseSchema).toMatchObject({
      properties: { jobId: { type: "string" } }
    });
    const [jobs] = reflect(
      fn({
        permission: `{ "production.jobs": "View" }`,
        result: `{ rows: [{ id: "j1" }], count: 1 as number | null }`
      })
    );
    expect(jobs?.paginates).toBe(true);
    expect(jobs?.responseSchema).toMatchObject({
      type: "array",
      items: { properties: { id: { type: "string" } } }
    });
  });

  it("refuses a paged result whose rows are not a list", () => {
    expect(() =>
      reflect(
        fn({
          permission: `{ "production.jobs": "View" }`,
          result: `{ rows: { id: "j1" }, count: 1 as number | null }`
        })
      )
    ).toThrow("a paged result's rows must be a list");
  });

  it("classifies with the catalog's own rules", () => {
    expect(reflect(fn({}))[0]?.classification).toBe("WRITE");
    expect(reflect(fn({ publish: `"destructive"` }))[0]?.classification).toBe(
      "DESTRUCTIVE"
    );
    expect(
      reflect(
        fn({ publish: `"read"`, permission: `{ "settings.apiKeys": "View" }` })
      )[0]?.classification
    ).toBe("READ");
    expect(() =>
      reflect(
        fn({ publish: `"read"`, permission: `{ "settings.apiKeys": "Edit" }` })
      )
    ).toThrow('publish "read" on a permission that requires create, update');
    expect(() => reflect(fn({ permission: `"system"` }))).toThrow(
      "names its permission"
    );
  });
});

describe("leafRule: the permission read off its type", () => {
  it("reads a gate written in place or named by a constant", () => {
    expect(ruleOf(`{ "production.jobs": "Edit" }`)).toEqual({
      "production.jobs": "Edit"
    });
    expect(
      ruleOf(
        "recost",
        `const recost = { "accounting.reporting": "Edit" } as const;`
      )
    ).toEqual({ "accounting.reporting": "Edit" });
    expect(ruleOf(`"employee"`)).toBe("employee");
  });

  it("reads a keyed rule and an anyOf rule", () => {
    expect(
      ruleOf(
        `{ by: "type", rules: { revenue: { "accounting.revenueRecognition": "Create" }, lease: { "accounting.leases": "Edit" } } }`
      )
    ).toEqual({
      by: "type",
      rules: {
        revenue: { "accounting.revenueRecognition": "Create" },
        lease: { "accounting.leases": "Edit" }
      }
    });
    const anyOf = ruleOf(
      `{ anyOf: [{ "parts.tools": "View" }, { "parts.parts": "View" }] } as const`
    ) as { anyOf: object[] };
    expect(anyOf.anyOf).toHaveLength(2);
    expect(anyOf.anyOf).toEqual(
      expect.arrayContaining([
        { "parts.tools": "View" },
        { "parts.parts": "View" }
      ])
    );
  });

  it("reads a row rule a helper builds, one case per page its type names", () => {
    const rule = ruleOf(
      `itemRule("Edit")`,
      `declare function itemRule<const L extends string>(level: L): {
  row: {
    id: "itemId";
    from: string;
    cases: { column: string; then: { "parts.tools": L } | { "parts.parts": L } }[];
  };
};`
    ) as { row: { id: string; cases: { then: object }[] } };
    expect(rule.row.id).toBe("itemId");
    expect(rule.row.cases.map((c) => c.then)).toEqual(
      expect.arrayContaining([
        { "parts.tools": "Edit" },
        { "parts.parts": "Edit" }
      ])
    );
  });
});

describe("outputSource", () => {
  it("writes a row the database types describe as that row schema", () => {
    const customer = {
      type: "object",
      properties: {
        accountManagerId: { type: ["string", "null"] },
        assignee: { type: ["string", "null"] },
        companyId: { type: "string" },
        customerTypeId: { type: ["string", "null"] }
      },
      required: ["accountManagerId", "assignee", "companyId", "customerTypeId"]
    };
    expect(outputSource({ type: "array", items: customer })).toMatch(
      /^z\.array\(rows\.\w+\.pick\(\{ accountManagerId: true, assignee: true, companyId: true, customerTypeId: true \}\)\)$/
    );
  });

  it("writes a shape no row has inline, with optional and nullable fields", () => {
    expect(
      outputSource({
        type: "object",
        properties: {
          changed: { type: "boolean" },
          note: { type: ["string", "null"] }
        },
        required: ["changed"]
      })
    ).toBe(
      "z.object({\n    changed: z.boolean(),\n    note: z.string().nullable().optional(),\n  })"
    );
  });
});
