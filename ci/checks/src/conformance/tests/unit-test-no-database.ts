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

/** The members a database client is called through: Supabase's `from` (also
 *  `storage.from`) and `rpc`, Kysely's query starters. */
const CLIENT_ENTRY_POINTS = new Set([
  "from",
  "rpc",
  "selectFrom",
  "insertInto",
  "updateTable",
  "deleteFrom"
]);

/** Kysely's query starters: named so only on a Kysely, whatever the value. */
const KYSELY_STARTERS = new Set([
  "selectFrom",
  "insertInto",
  "updateTable",
  "deleteFrom"
]);

/** A PostgREST path, and the calls a fetch stub routes a request with. */
const POSTGREST = /\/rest\/v1\//;
const ROUTING_METHODS = new Set([
  "endsWith",
  "startsWith",
  "includes",
  "match",
  "test"
]);

/** The types a fake database client is cast to, or a fake driver implements. */
const CLIENT_TYPES = new Set([
  "SupabaseClient",
  "PostgrestClient",
  "Kysely",
  "KyselyTx",
  "Pool",
  "PoolClient",
  "Driver",
  "DatabaseConnection",
  "DummyDriver"
]);

/**
 * A unit test tests a pure unit by value. Code that reads or writes the
 * database is tested against a real one in `tests/integration`: a faked
 * client (a Kysely on a driver of the test's own, a Supabase client on a
 * stubbed `fetch`, a hand-rolled `from(table)`) proves only that the code
 * agrees with the fake. A unit test that opens a real connection fails where
 * no stack runs, or skips itself and is never run. See
 * `.claude/rules/testing.md` → Mocks.
 *
 * Fails, in a `*.test.ts(x)` or a shared `*-test-fixture.ts(x)` under
 * `apps/<app>/app/` or `packages/<p>/src/`:
 * - a call of `createClient` imported from `@supabase/supabase-js`, or of
 *   `getCarbonServiceRole`, whatever its `fetch`;
 * - `new Pool(…)` or `new Client(…)` from `pg` (also `new pg.Pool(…)`);
 * - `new Kysely(…)`, on any dialect or driver;
 * - a hand-rolled Supabase or Kysely client: a function-valued `from` or
 *   `rpc` (`from(table) {…}`, `from: vi.fn(…)`), or any `selectFrom`,
 *   `insertInto`, `updateTable` or `deleteFrom`, on an object literal or a
 *   class;
 * - a fetch stub that answers PostgREST: a `/rest/v1/` path compared with
 *   `===`, matched with `endsWith` and the like, or a `case` label;
 * - a value cast to a database client type (`{ from } as unknown as
 *   SupabaseClient`, `{} as pg.Pool`), or a class that implements or extends
 *   a Kysely driver;
 * - a read of `DATABASE_URL` or `SUPABASE_DB_URL` from `process.env`, or by
 *   name (`getEnv("SUPABASE_DB_URL")`).
 */
export const unitTestNoDatabase = defineCheck({
  files: (root) =>
    loadTestFiles(root, ["apps", "packages"], { fixtures: true }).filter(
      ({ file }) => /^(?:apps\/[^/]+\/app|packages\/[^/]+\/src)\//.test(file)
    ),
  id: "unit-test-no-database",
  description: "A unit test beside the code touches no database, real or faked",
  provenance: {
    deprecates:
      "a *.test.ts or *-test-fixture.ts beside the code that builds a Supabase, pg or Kysely client, real or faked, or reads DATABASE_URL / SUPABASE_DB_URL",
    replacedBy:
      "an integration test in tests/integration, or a pure function tested by value (.claude/rules/testing.md → Mocks)",
    since: "2026-12-03",
    guards: {
      rule: ".claude/rules/testing.md",
      reason:
        "A unit test on a faked database proves only that the code agrees with the fake; one on a real database fails or skips where none runs."
    }
  },
  rule() {
    const message =
      "A unit test touches no database, real or faked. Move this test to tests/integration, or extract the decision into a pure function and test that by value (.claude/rules/testing.md → Mocks)";
    const urls = new Set(["DATABASE_URL", "SUPABASE_DB_URL"]);

    return (file, contents) => {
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

      const isProcessEnv = (node: Node) =>
        isNamedMember(node) &&
        node.property.name === "env" &&
        node.object.type === "Identifier" &&
        node.object.name === "process";

      // A hand-rolled client: a member named for Supabase's or Kysely's
      // entry points whose value is a function (`from(table) {…}`,
      // `selectFrom: () => …`), on an object literal or a class.
      const isFakeClientMember = (node: Node): boolean => {
        if (node.type !== "Property" && node.type !== "MethodDefinition")
          return false;
        if (node.computed || node.key.type !== "Identifier") return false;
        if (!CLIENT_ENTRY_POINTS.has(node.key.name)) return false;
        const value = node.value;
        if (!value) return false;
        if (KYSELY_STARTERS.has(node.key.name)) return true;
        if (
          value.type === "FunctionExpression" ||
          value.type === "ArrowFunctionExpression"
        )
          return true;
        // `from: vi.fn(…)`
        return (
          value.type === "CallExpression" &&
          isNamedMember(value.callee) &&
          value.callee.object.type === "Identifier" &&
          value.callee.object.name === "vi" &&
          value.callee.property.name === "fn"
        );
      };

      const namesClientType = (type: Node | null | undefined): boolean => {
        if (type?.type !== "TSTypeReference") return false;
        const name =
          type.typeName.type === "TSQualifiedName"
            ? type.typeName.right.name
            : type.typeName.type === "Identifier"
              ? type.typeName.name
              : "";
        return CLIENT_TYPES.has(name);
      };

      // `x as unknown as SupabaseClient`, `x satisfies Driver`, and a class
      // that implements a driver or extends `DummyDriver`.
      const isFakeClientType = (node: Node): boolean => {
        if (
          node.type === "TSAsExpression" ||
          node.type === "TSSatisfiesExpression"
        )
          return namesClientType(node.typeAnnotation);
        if (node.type !== "ClassDeclaration" && node.type !== "ClassExpression")
          return false;
        const extendsDriver =
          node.superClass?.type === "Identifier" &&
          CLIENT_TYPES.has(node.superClass.name);
        const implementsDriver = (node.implements ?? []).some(
          (clause) =>
            clause.expression.type === "Identifier" &&
            CLIENT_TYPES.has(clause.expression.name)
        );
        return extendsDriver || implementsDriver;
      };

      const namesPostgrest = (node: Node | null | undefined): boolean => {
        if (node?.type === "Literal")
          return typeof node.value === "string" && POSTGREST.test(node.value);
        if (node?.type === "TemplateLiteral")
          return node.quasis.some((q) => POSTGREST.test(q.value.raw));
        return false;
      };

      // A fetch stub that answers PostgREST: it routes a request on a
      // `/rest/v1/` path (`url.pathname === "/rest/v1/item"`,
      // `url.endsWith("/rest/v1/rpc/get_claims")`, `case "/rest/v1/…":`).
      const routesPostgrest = (node: Node): boolean => {
        if (node.type === "BinaryExpression")
          return (
            ["===", "!==", "==", "!="].includes(node.operator) &&
            (namesPostgrest(node.left) || namesPostgrest(node.right))
          );
        if (node.type === "SwitchCase") return namesPostgrest(node.test);
        return (
          node.type === "CallExpression" &&
          isNamedMember(node.callee) &&
          ROUTING_METHODS.has(node.callee.property.name) &&
          node.arguments.some(namesPostgrest)
        );
      };

      const opensDatabase = (node: Node): boolean => {
        if (
          isFakeClientMember(node) ||
          isFakeClientType(node) ||
          routesPostgrest(node)
        )
          return true;
        if (node.type === "CallExpression") {
          const { callee } = node;
          if (callee.type !== "Identifier") return false;
          if (
            callee.name === "getCarbonServiceRole" ||
            imported.get(callee.name) === "supabase"
          )
            return true;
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
            if (callee.name === "Kysely") return true;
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
