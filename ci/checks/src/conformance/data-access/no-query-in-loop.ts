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
// once. A loop over id batches (`chunk(ids, 50)`, `idChunks`) is the fix for
// a URL-length cap, not N+1, and passes, as does a loop that steps through
// ids in batches (`i += 500`). So does a loop over a fixed list
// written in the file (`for (const table of ["customer", "supplier"])`), and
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

    /** A list of id batches (`chunk(ids, 50)`): one query per batch is the fix. */
    const isBatches = (node: Node): boolean => {
      const head =
        node.type === "CallExpression" && node.callee.type === "Identifier"
          ? node.callee.name
          : node.type === "Identifier"
            ? node.name
            : "";
      return /^(?:chunk|batch)/i.test(head) || /(?:Chunks|Batches)$/.test(head);
    };

    /** Names of `const X = [ … ]` array literals: a fixed list, not data. */
    function constArrays(program: Node): Set<string> {
      const names = new Set<string>();
      walk(program, (node) => {
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          node.init &&
          (node.init.type === "ArrayExpression" ||
            (node.init.type === "TSAsExpression" &&
              node.init.expression.type === "ArrayExpression"))
        ) {
          names.add(node.id.name);
        }
      });
      return names;
    }
    let fixedLists = new Set<string>();
    const isFixedList = (node: Node): boolean =>
      node.type === "ArrayExpression" ||
      (node.type === "TSAsExpression" && isFixedList(node.expression)) ||
      (node.type === "Identifier" && fixedLists.has(node.name));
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
      fixedLists = constArrays(program);
      const out: Violation[] = [];
      walk(program, (node, ancestors) => {
        if (!isQueryStart(node)) return;
        if (laterNames(ancestors, node).includes("in")) return;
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
