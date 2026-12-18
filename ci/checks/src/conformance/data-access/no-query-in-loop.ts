// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { typescript } from "../../sources/inputs";
import {
  isNamedMember,
  type Node,
  parseTypescript,
  walk
} from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// A query per item (N+1) turns a list of 200 rows into 200 round trips: each
// is ~30 ms through PostgREST, so the page or job takes seconds. Collect the
// ids and read them in one `.in()` call, an embed or a view; write rows in one
// insert or upsert.
//
// A query starts with `x.from(…)` or `x.rpc(…)` (supabase-js; a PascalCase
// head such as `Array.from` and any chain through `.storage` are not
// queries), or a Kysely `selectFrom`, `insertInto`, `updateTable`,
// `deleteFrom`. It is flagged when it runs once per item: inside the body of
// a `for`, `for…of`, `for…in`, `while` or `do` loop, or inside a callback
// handed to `map`, `flatMap`, `forEach`, `filter`, `some`, `every` or
// `reduce`. A function declared inside the loop is not followed: it may run
// once. A loop over id batches, the result of a call named for chunks
// (`chunk(ids, 50)`, directly or through the name it was stored in), is the
// fix for a URL-length cap, not N+1, and passes, as does a loop that steps
// through ids in batches (`i += 500`). So does a loop over a fixed list
// written with literals in the file (`for (const table of ["customer",
// "supplier"])`; a list built with a spread holds data), and
// a query that filters with `.in()` or Kysely's `"in"`: a graph walk or a
// group of ids reads one set per query.
//
// A loop that must write one row at a time (each write reads the one before)
// is a baseline entry, with the reason in the code beside it.
export const noQueryInLoop = defineCheck({
  id: "no-query-in-loop",
  description:
    "No supabase-js or Kysely query runs once per item, inside a loop or an array callback: collect the ids into one .in() call, an embed or a view, and write rows in one statement.",
  provenance: {
    deprecates: "a query inside a loop or a .map/.forEach callback (N+1)",
    replacedBy:
      "one query over all the ids (.in(), an embed, a view), or one multi-row write",
    since: "2026-12-09",
    guards: {
      rule: "AGENTS.md",
      reason:
        "each query is a network round trip, so a per-item query makes a list's cost grow with its length"
    }
  },
  files: typescript,
  rule() {
    const startsQuery =
      /\.(?:from|rpc|selectFrom|insertInto|updateTable|deleteFrom)\s*[(<]/;
    const supabaseStarts = new Set(["from", "rpc"]);
    const tableVerbs = new Set([
      "select",
      "insert",
      "update",
      "upsert",
      "delete"
    ]);
    const kyselyStarts = new Set([
      "selectFrom",
      "insertInto",
      "updateTable",
      "deleteFrom"
    ]);
    const perItemCallbacks = new Set([
      "map",
      "flatMap",
      "forEach",
      "filter",
      "some",
      "every",
      "reduce"
    ]);
    const loops = new Set([
      "ForStatement",
      "ForOfStatement",
      "ForInStatement",
      "WhileStatement",
      "DoWhileStatement"
    ]);
    const isFunction = (node: Node) =>
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression";

    /** The names along a member chain, from the call back to its head. */
    function chainNames(node: Node): { names: string[]; head: Node } {
      const names: string[] = [];
      let at: Node = node;
      for (;;) {
        if (at.type === "CallExpression") at = at.callee;
        else if (at.type === "TSNonNullExpression") at = at.expression;
        else if (at.type === "MemberExpression") {
          if (isNamedMember(at)) names.push(at.property.name);
          at = at.object;
        } else break;
      }
      return { names, head: at };
    }

    function isQueryStart(call: Node): boolean {
      if (call.type !== "CallExpression" || !isNamedMember(call.callee)) {
        return false;
      }
      const name = call.callee.property.name;
      if (kyselyStarts.has(name)) return true;
      if (!supabaseStarts.has(name)) return false;
      const { names, head } = chainNames(call.callee.object);
      if (names.includes("storage")) return false;
      if (head.type === "Identifier" && /^[A-Z]/.test(head.name)) return false;
      return true;
    }

    /** `chunk(ids, 50)`, `idChunks(…)`, `await chunkFilterValues(…)`: a call that splits ids into batches. */
    const isChunkCall = (node: Node | null | undefined): boolean => {
      if (!node) return false;
      if (node.type === "AwaitExpression") return isChunkCall(node.argument);
      if (node.type === "TSAsExpression") return isChunkCall(node.expression);
      if (node.type !== "CallExpression") return false;
      const callee = node.callee;
      const name =
        callee.type === "Identifier"
          ? callee.name
          : isNamedMember(callee)
            ? callee.property.name
            : "";
      return /chunk/i.test(name);
    };

    /** Written with literals only: a fixed list in the code, not data. */
    const isLiteral = (node: Node | null): boolean =>
      !!node &&
      (node.type === "Literal" ||
        (node.type === "TemplateLiteral" && node.expressions.length === 0) ||
        (node.type === "TSAsExpression" && isLiteral(node.expression)) ||
        (node.type === "ArrayExpression" &&
          node.elements.every((e: Node | null) => isLiteral(e))) ||
        (node.type === "ObjectExpression" &&
          node.properties.every(
            (p: Node) =>
              p.type === "Property" && !p.computed && isLiteral(p.value)
          )));

    /**
     * The names that hold id batches (`const groups = chunk(ids, 50)`) and the
     * names that hold a fixed list (`const tables = ["customer", "supplier"]`).
     * A name declared twice counts only when every declaration does.
     */
    function listNames(program: Node): {
      batches: Set<string>;
      fixed: Set<string>;
    } {
      const seen = new Map<string, { batch: boolean; fixed: boolean }>();
      walk(program, (node) => {
        if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier")
          return;
        const before = seen.get(node.id.name) ?? { batch: true, fixed: true };
        seen.set(node.id.name, {
          batch: before.batch && isChunkCall(node.init),
          fixed:
            before.fixed &&
            !!node.init &&
            (node.init.type === "ArrayExpression" ||
              (node.init.type === "TSAsExpression" &&
                node.init.expression.type === "ArrayExpression")) &&
            isLiteral(node.init)
        });
      });
      const names = (key: "batch" | "fixed") =>
        new Set([...seen].filter(([, v]) => v[key]).map(([name]) => name));
      return { batches: names("batch"), fixed: names("fixed") };
    }
    let lists = { batches: new Set<string>(), fixed: new Set<string>() };

    /** A list of id batches: one query per batch is the fix, not N+1. */
    const isBatches = (node: Node): boolean =>
      isChunkCall(node) ||
      (node.type === "Identifier" && lists.batches.has(node.name));

    /** A list written in the code; an inline one with a spread holds data. */
    const isFixedList = (node: Node): boolean =>
      (node.type === "ArrayExpression" &&
        node.elements.every((e: Node | null) => e?.type !== "SpreadElement")) ||
      (node.type === "TSAsExpression" && isFixedList(node.expression)) ||
      (node.type === "Identifier" && lists.fixed.has(node.name));
    const overItems = (node: Node) => !isBatches(node) && !isFixedList(node);

    /**
     * The methods chained after the query start: `.select().in()` gives select,
     * in. A Kysely `.where(col, "in", ids)` counts as `in`.
     */
    function laterNames(ancestors: Node[], start: Node): string[] {
      const names: string[] = [];
      let child = start;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const at = ancestors[i] as Node;
        if (at.type === "MemberExpression" && at.object === child) {
          if (isNamedMember(at)) names.push(at.property.name);
        } else if (at.type === "CallExpression" && at.callee === child) {
          const [, operator] = at.arguments;
          if (operator?.type === "Literal" && operator.value === "in") {
            names.push("in");
          }
        } else {
          break;
        }
        child = at;
      }
      return names;
    }

    /** Whether `fn` is the callback of `items.map(…)` and its kin. */
    function isPerItemCallback(fn: Node, parent: Node | undefined): boolean {
      return (
        parent?.type === "CallExpression" &&
        parent.arguments[0] === fn &&
        isNamedMember(parent.callee) &&
        perItemCallbacks.has(parent.callee.property.name) &&
        overItems(parent.callee.object)
      );
    }

    /** `for (…; …; i += CHUNK)`: each pass handles a batch of ids, not one. */
    const stridesInBatches = (loop: Node): boolean =>
      loop.type === "ForStatement" &&
      loop.update?.type === "AssignmentExpression" &&
      loop.update.operator === "+=" &&
      !(loop.update.right.type === "Literal" && loop.update.right.value === 1);

    /** Whether the loop's body (not its head) holds `node`. */
    function inLoopBody(loop: Node, child: Node): boolean {
      return "body" in loop && loop.body === child;
    }

    return (file, contents) => {
      if (!startsQuery.test(contents)) return [];
      const { program } = parseTypescript(file, contents);
      lists = listNames(program);
      const out: Violation[] = [];
      walk(program, (node, ancestors) => {
        if (!isQueryStart(node)) return;
        const later = laterNames(ancestors, node);
        if (later.includes("in")) return;
        // supabase-js `.from(table)` reads or writes only with a verb after
        // it; a `.from` without one (`orderStatus.from("Posted")`) is another
        // API that shares the name.
        if (
          node.type === "CallExpression" &&
          isNamedMember(node.callee) &&
          node.callee.property.name === "from" &&
          !later.some((name) => tableVerbs.has(name))
        )
          return;
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const at = ancestors[i] as Node;
          const child = (ancestors[i + 1] ?? node) as Node;
          if (isFunction(at)) {
            if (isPerItemCallback(at, ancestors[i - 1])) break;
            return;
          }
          if (loops.has(at.type) && inLoopBody(at, child)) {
            if (at.type === "ForStatement" && stridesInBatches(at)) return;
            if (
              (at.type === "ForOfStatement" || at.type === "ForInStatement") &&
              !overItems(at.right)
            ) {
              return;
            }
            break;
          }
          if (i === 0) return;
        }
        const line = lineOf(contents, node.start);
        out.push({
          file,
          line,
          snippet: contents.split("\n")[line - 1]?.trim() ?? "",
          message:
            "This query runs once per item (N+1): read all the ids in one query (.in(), an embed or a view), or write all the rows in one statement."
        });
      });
      return out;
    };
  }
});
