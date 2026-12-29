// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  calleeName,
  memberName,
  type Node,
  type NodeOf,
  type Rule,
  stringValue
} from "../syntax.ts";

/** Kysely's query starters: named so only on a Kysely, whatever the value. */
const kyselyStarters = new Set([
  "selectFrom",
  "insertInto",
  "updateTable",
  "deleteFrom"
]);

/** The types a fake database client is cast to, or a fake driver implements. */
const clientTypes = new Set([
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

const databaseUrl = /^(?:DATABASE_URL|SUPABASE_DB_URL)$/;

/** A PostgREST path, and the calls a fetch stub routes a request with. */
const postgrest = /\/rest\/v1\//;
const routes = /^(?:endsWith|startsWith|includes|match|test)$/;

const namesPostgrest = (node: Node | null): boolean =>
  node?.type === "TemplateLiteral"
    ? node.quasis.some(({ value }) => postgrest.test(value.raw))
    : postgrest.test(stringValue(node) ?? "");

function namesClientType(type: Node): boolean {
  if (type.type !== "TSTypeReference") return false;
  const { typeName } = type;
  const name = typeName.type === "TSQualifiedName" ? typeName.right : typeName;
  return name.type === "Identifier" && clientTypes.has(name.name);
}

/**
 * A member named for Supabase's or Kysely's entry points whose value is a
 * function (`from(table) {…}`, `from: vi.fn(…)`, `selectFrom: () => …`).
 */
function isFakeClientMember(
  node: NodeOf<"Property"> | NodeOf<"MethodDefinition">
): boolean {
  if (node.computed || node.key.type !== "Identifier") return false;
  const { name } = node.key;
  if (kyselyStarters.has(name)) return true;
  if (name !== "from" && name !== "rpc") return false;
  const { value } = node;
  return (
    value.type === "FunctionExpression" ||
    value.type === "ArrowFunctionExpression" ||
    (value.type === "CallExpression" &&
      value.callee.type === "MemberExpression" &&
      value.callee.object.type === "Identifier" &&
      value.callee.object.name === "vi" &&
      memberName(value.callee) === "fn")
  );
}

/** `process.env.DATABASE_URL`, `process.env["SUPABASE_DB_URL"]` */
function readsDatabaseUrl(node: NodeOf<"MemberExpression">): boolean {
  const { object, property } = node;
  return (
    memberName(object) === "env" &&
    object.type === "MemberExpression" &&
    object.object.type === "Identifier" &&
    object.object.name === "process" &&
    databaseUrl.test(memberName(node) ?? stringValue(property) ?? "")
  );
}

/**
 * A unit test tests a pure unit by value. Code that reads or writes the
 * database is tested against a real one in `tests/integration`: a faked client
 * (a Kysely on a driver of the test's own, a Supabase client on a stubbed
 * `fetch`, a hand-rolled `from(table)`) proves only that the code agrees with
 * the fake. A unit test that opens a real connection fails where no stack runs,
 * or skips itself and is never run. See `.claude/rules/testing.md` → Mocks.
 */
export const unitTestNoDatabase: Rule = {
  create(context) {
    // What each imported name is: Supabase's `createClient`, the `pg` module,
    // or its `Pool` / `Client`.
    const imported = new Map<string, "supabase" | "pg" | "pg-class">();
    // The end of the last report: what is inside it is the same database.
    let reportedTo = -1;

    const reportIf = (node: Node, opens: boolean) => {
      if (!opens || node.range[0] < reportedTo) return;
      reportedTo = node.range[1];
      context.report({
        node,
        message:
          "A unit test touches no database, real or faked. Move this test to tests/integration, or extract the decision into a pure function and test that by value (.claude/rules/testing.md → Mocks)"
      });
    };
    const checkMember = (
      node: NodeOf<"Property"> | NodeOf<"MethodDefinition">
    ) => reportIf(node, isFakeClientMember(node));
    const checkCast = (
      node: NodeOf<"TSAsExpression"> | NodeOf<"TSSatisfiesExpression">
    ) => reportIf(node, namesClientType(node.typeAnnotation));
    const checkClass = (
      node: NodeOf<"ClassDeclaration"> | NodeOf<"ClassExpression">
    ) =>
      reportIf(
        node,
        [
          node.superClass,
          ...(node.implements ?? []).map(({ expression }) => expression)
        ].some(
          (type) => type?.type === "Identifier" && clientTypes.has(type.name)
        )
      );

    return {
      ImportDeclaration({ source, specifiers }) {
        for (const specifier of specifiers) {
          const name =
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : undefined;
          const from = stringValue(source);
          if (from === "@supabase/supabase-js" && name === "createClient")
            imported.set(specifier.local.name, "supabase");
          if (from === "pg")
            imported.set(
              specifier.local.name,
              name === "Pool" || name === "Client" ? "pg-class" : "pg"
            );
        }
      },
      Property: checkMember,
      MethodDefinition: checkMember,
      TSAsExpression: checkCast,
      TSSatisfiesExpression: checkCast,
      ClassDeclaration: checkClass,
      ClassExpression: checkClass,
      BinaryExpression(node) {
        reportIf(
          node,
          /^[=!]==?$/.test(node.operator) &&
            (namesPostgrest(node.left) || namesPostgrest(node.right))
        );
      },
      SwitchCase(node) {
        reportIf(node, namesPostgrest(node.test));
      },
      CallExpression(node) {
        const { callee } = node;
        reportIf(
          node,
          callee.type === "Identifier"
            ? callee.name === "getCarbonServiceRole" ||
                imported.get(callee.name) === "supabase" ||
                databaseUrl.test(stringValue(node.arguments[0]) ?? "")
            : routes.test(memberName(callee) ?? "") &&
                node.arguments.some(namesPostgrest)
        );
      },
      NewExpression(node) {
        const { callee } = node;
        const isPgClass =
          callee.type === "Identifier"
            ? imported.get(callee.name) === "pg-class"
            : callee.type === "MemberExpression" &&
              callee.object.type === "Identifier" &&
              imported.get(callee.object.name) === "pg" &&
              /^(?:Pool|Client)$/.test(memberName(callee) ?? "");
        reportIf(node, isPgClass || calleeName(node) === "Kysely");
      },
      MemberExpression(node) {
        reportIf(node, readsDatabaseUrl(node));
      }
    };
  }
};
