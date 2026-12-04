// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import {
  isNamedMember,
  type Node,
  parseTypescript,
  walk
} from "../../sources/syntax";
import { loadTestFiles } from "../../sources/test-files";
import { lineOf } from "../../sources/text";

/**
 * A unit test beside the code runs where no database is: in CI, on a laptop
 * without a stack. One that opens a real connection fails there, or skips
 * itself and is never run. A test whose truth is in Postgres lives in
 * `tests/integration`; the decision around a query is a pure function tested
 * by value. See `.claude/rules/testing.md` → Where a check lives.
 *
 * Fails, in a `*.test.ts(x)` under `apps/<app>/app/` or `packages/<p>/src/`:
 * - a call of `createClient` imported from `@supabase/supabase-js`, or of
 *   `getCarbonServiceRole`, unless the test fakes the network: the call's
 *   options pass a `fetch`, or the file stubs it (`vi.stubGlobal("fetch", …)`,
 *   `vi.spyOn(globalThis, "fetch")`);
 * - `new Pool(…)` or `new Client(…)` from `pg` (also `new pg.Pool(…)`);
 * - `new Kysely(…)` on a real dialect (`PostgresDialect`, `PostgresJSDialect`,
 *   …). A Kysely on a `DummyDriver` or a driver of the test's own compiles
 *   queries without a database;
 * - a read of `DATABASE_URL` or `SUPABASE_DB_URL` from `process.env`, or by
 *   name (`getEnv("SUPABASE_DB_URL")`).
 */
export const unitTestNoDatabase = defineCheck({
  files: (root) =>
    loadTestFiles(root, ["apps", "packages"]).filter(({ file }) =>
      /^(?:apps\/[^/]+\/app|packages\/[^/]+\/src)\//.test(file)
    ),
  id: "unit-test-no-database",
  description:
    "A unit test beside the code opens no database or Supabase client",
  provenance: {
    deprecates:
      "a *.test.ts beside the code that creates a Supabase, pg or Kysely client, or reads DATABASE_URL / SUPABASE_DB_URL",
    replacedBy:
      "an integration test in tests/integration, or a pure function tested by value (.claude/rules/testing.md → Where a check lives)",
    since: "2026-12-03",
    guards: {
      rule: ".claude/rules/testing.md",
      reason:
        "A unit test that needs a database fails or skips where none runs, so the rule it names goes untested."
    }
  },
  rule() {
    const message =
      "A unit test opens no database. Move this test to tests/integration, or extract the decision into a pure function and test that by value (.claude/rules/testing.md → Where a check lives)";
    const urls = new Set(["DATABASE_URL", "SUPABASE_DB_URL"]);

    return (file, contents) => {
      if (
        !/createClient|getCarbonServiceRole|Pool|Client|Kysely|DATABASE_URL|SUPABASE_DB_URL/.test(
          contents
        )
      )
        return [];
      const { program, module } = parseTypescript(file, contents);
      const text = (node: Node) => contents.slice(node.start, node.end);

      // Local name → what it is: `supabase` for createClient, `pg` for the
      // pg module, `pg-class` for its Pool / Client.
      const imported = new Map<string, "supabase" | "pg" | "pg-class">();
      for (const { moduleRequest, entries } of module.staticImports) {
        for (const { importName, localName } of entries) {
          if (
            moduleRequest.value === "@supabase/supabase-js" &&
            importName.name === "createClient"
          )
            imported.set(localName.value, "supabase");
          if (moduleRequest.value === "pg") {
            const named =
              importName.name === "Pool" || importName.name === "Client";
            imported.set(localName.value, named ? "pg-class" : "pg");
          }
        }
      }

      let stubsFetch = false;
      walk(program, (node) => {
        if (
          node.type === "CallExpression" &&
          isNamedMember(node.callee) &&
          (node.callee.property.name === "stubGlobal" ||
            node.callee.property.name === "spyOn") &&
          node.arguments.some(
            (argument) =>
              argument.type === "Literal" && argument.value === "fetch"
          )
        )
          stubsFetch = true;
      });

      const isProcessEnv = (node: Node) =>
        isNamedMember(node) &&
        node.property.name === "env" &&
        node.object.type === "Identifier" &&
        node.object.name === "process";

      const opensDatabase = (node: Node): boolean => {
        if (node.type === "CallExpression") {
          const { callee } = node;
          if (callee.type !== "Identifier") return false;
          const supabase =
            callee.name === "getCarbonServiceRole" ||
            imported.get(callee.name) === "supabase";
          if (supabase)
            return (
              !stubsFetch &&
              !node.arguments.some((a) => /\bfetch\b/.test(text(a)))
            );
          const [name] = node.arguments;
          return (
            name?.type === "Literal" &&
            typeof name.value === "string" &&
            urls.has(name.value)
          );
        }
        if (node.type === "NewExpression") {
          const { callee } = node;
          if (callee.type === "Identifier") {
            if (callee.name === "Kysely")
              return /\b\w*Dialect\s*\(/.test(text(node));
            return imported.get(callee.name) === "pg-class";
          }
          return (
            isNamedMember(callee) &&
            callee.object.type === "Identifier" &&
            imported.get(callee.object.name) === "pg" &&
            (callee.property.name === "Pool" ||
              callee.property.name === "Client")
          );
        }
        if (node.type !== "MemberExpression" || !isProcessEnv(node.object))
          return false;
        if (isNamedMember(node)) return urls.has(node.property.name);
        return (
          node.property.type === "Literal" &&
          typeof node.property.value === "string" &&
          urls.has(node.property.value)
        );
      };

      const violations: Violation[] = [];
      walk(program, (node) => {
        if (!opensDatabase(node)) return;
        violations.push({
          file,
          line: lineOf(contents, node.start),
          snippet: text(node).split("\n")[0] ?? "",
          message
        });
        return false;
      });
      return violations;
    };
  }
});
