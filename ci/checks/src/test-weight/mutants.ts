// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Node, parseTypescript, walk } from "../sources/syntax";

// A test earns its place when it catches a mistake no other test catches.
// The mistakes are mutants: small edits to the code under test (a flipped
// comparison, an emptied body, a dropped filter). A test that kills no mutant
// the rest of the suite does not also kill is redundant, and one that kills no
// mutant at all checks nothing in the code it imports. This file makes the
// mutants; `tests.ts` reads the tests, `engine.ts` runs them, `judge.ts`
// decides.

/** One edit to a source file: replace `[start, end)` with `text`. */
export type Mutant = { id: string; start: number; end: number; text: string };

const SWAPS: Record<string, string> = {
  "===": "!==",
  "!==": "===",
  "==": "!=",
  "!=": "==",
  "<": ">=",
  ">=": "<",
  ">": "<=",
  "<=": ">",
  "+": "-",
  "-": "+",
  "*": "/",
  "/": "*",
  "&&": "||",
  "||": "&&",
  "??": "&&"
};
const COMPARISONS = new Set([
  "===",
  "!==",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "in",
  "instanceof"
]);

/** An expression that can only be true or false, read from its syntax alone. */
function isBoolean(node: Node): boolean {
  if (node.type === "ParenthesizedExpression")
    return isBoolean(node.expression);
  if (node.type === "BinaryExpression") return COMPARISONS.has(node.operator);
  if (node.type === "UnaryExpression") return node.operator === "!";
  if (node.type === "LogicalExpression")
    return (
      node.operator !== "??" && isBoolean(node.left) && isBoolean(node.right)
    );
  return false;
}

const DROPPABLE_CALLS = new Set([
  "filter",
  "sort",
  "slice",
  "reverse",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "flat",
  "map"
]);

/**
 * The top-level declarations `names` points at, by their ranges: a function,
 * or a `const` that holds a function or a value. `null` names means every
 * declaration (a default or namespace import uses the whole module).
 */
function declarationRanges(
  program: Node,
  names: Set<string> | null
): [number, number][] {
  const ranges: [number, number][] = [];
  for (const statement of (program as { body: Node[] }).body) {
    const node =
      statement.type === "ExportNamedDeclaration" && statement.declaration
        ? statement.declaration
        : statement;
    if (node.type === "FunctionDeclaration" && node.id) {
      if (!names || names.has(node.id.name))
        ranges.push([node.start, node.end]);
    } else if (node.type === "VariableDeclaration") {
      for (const d of node.declarations) {
        if (d.id.type === "Identifier" && (!names || names.has(d.id.name))) {
          ranges.push([d.start, d.end]);
        }
      }
    }
  }
  return ranges;
}

/**
 * The mutants of `source` inside the declarations a test imports by name
 * (`names`; `null` for the whole file). Each is an edit a test should notice.
 */
export function mutantsOf(
  file: string,
  source: string,
  names: Set<string> | null
): Mutant[] {
  const { program } = parseTypescript(file, source);
  const ranges = declarationRanges(program, names);
  const inside = (node: Node) =>
    ranges.some(([s, e]) => node.start >= s && node.end <= e);
  // A literal in a data table (a top-level array or object) changes data, not
  // behaviour: its mutants cost a run each and say little about a test.
  const functions: [number, number][] = [];
  walk(program, (node) => {
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      functions.push([node.start, node.end]);
    }
  });
  const inFunction = (node: Node) =>
    functions.some(([s, e]) => node.start >= s && node.end <= e);
  const out: Mutant[] = [];
  const add = (start: number, end: number, text: string) =>
    out.push({ id: `${file}#${start}-${end}:${text}`, start, end, text });
  const slice = (node: Node) => source.slice(node.start, node.end);

  walk(program, (node) => {
    if (!inside(node)) return;
    if (
      (node.type === "BinaryExpression" || node.type === "LogicalExpression") &&
      SWAPS[node.operator]
    ) {
      add(
        node.start,
        node.end,
        `(${slice(node.left)}) ${SWAPS[node.operator]} (${slice(node.right)})`
      );
    }
    if (
      (node.type === "IfStatement" || node.type === "ConditionalExpression") &&
      node.test
    ) {
      add(node.test.start, node.test.end, "true");
      add(node.test.start, node.test.end, "false");
    }
    if (node.type === "Literal" && inFunction(node)) {
      if (typeof node.value === "boolean") {
        add(node.start, node.end, String(!node.value));
      } else if (typeof node.value === "number") {
        add(node.start, node.end, String(node.value + 1));
      } else if (typeof node.value === "string" && node.value !== "") {
        add(node.start, node.end, '""');
      }
    }
    if (node.type === "ReturnStatement" && node.argument) {
      add(node.argument.start, node.argument.end, "undefined as never");
    }
    // A predicate that always says yes, or always no: the mistake a test of
    // only one answer misses.
    const answer =
      node.type === "ReturnStatement"
        ? node.argument
        : node.type === "ArrowFunctionExpression" &&
            node.body?.type !== "BlockStatement"
          ? node.body
          : null;
    if (answer && isBoolean(answer)) {
      add(answer.start, answer.end, "true");
      add(answer.start, answer.end, "false");
    }
    if (node.type === "UnaryExpression" && node.operator === "!") {
      add(node.start, node.end, slice(node.argument));
    }
    if (node.type === "ArrayExpression" && node.elements.length > 0) {
      add(node.start, node.end, "[]");
    }
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.property.type === "Identifier" &&
      DROPPABLE_CALLS.has(node.callee.property.name)
    ) {
      add(node.start, node.end, slice(node.callee.object));
    }
    if (
      (node.type === "FunctionDeclaration" ||
        node.type === "ArrowFunctionExpression" ||
        node.type === "FunctionExpression") &&
      node.body?.type === "BlockStatement" &&
      node.body.body.length > 0
    ) {
      add(node.body.start, node.body.end, "{ return undefined as never; }");
    }
  });
  return out;
}

/** `source` with `mutant` applied. */
export function applyMutant(source: string, mutant: Mutant): string {
  return source.slice(0, mutant.start) + mutant.text + source.slice(mutant.end);
}

/** The identifiers `source` uses between `start` and `end`. */
export function identifiersIn(
  file: string,
  source: string,
  start: number,
  end: number
): Set<string> {
  const names = new Set<string>();
  walk(parseTypescript(file, source).program, (node) => {
    if (node.end < start || node.start > end) return false;
    if (node.type === "Identifier") names.add(node.name);
  });
  return names;
}

/**
 * The top-level declarations of a module that `seeds` reach: the seeds, and
 * every declaration a reached one names, in the order they are reached (the
 * seeds first). A test that calls `total` reaches the `round` that `total`
 * calls.
 */
export function reachable(
  file: string,
  source: string,
  seeds: Iterable<string>
): string[] {
  const { program } = parseTypescript(file, source);
  const declared = new Map<string, Node>();
  for (const statement of (program as { body: Node[] }).body) {
    const node =
      statement.type === "ExportNamedDeclaration" && statement.declaration
        ? statement.declaration
        : statement;
    if (node.type === "FunctionDeclaration" && node.id) {
      declared.set(node.id.name, node);
    } else if (node.type === "VariableDeclaration") {
      for (const d of node.declarations) {
        if (d.id.type === "Identifier") declared.set(d.id.name, d);
      }
    }
  }
  const order: string[] = [];
  const queue = [...seeds].filter((name) => declared.has(name));
  const seen = new Set(queue);
  while (queue.length > 0) {
    const name = queue.shift() as string;
    order.push(name);
    walk(declared.get(name) as Node, (node) => {
      if (
        node.type === "Identifier" &&
        declared.has(node.name) &&
        !seen.has(node.name)
      ) {
        seen.add(node.name);
        queue.push(node.name);
      }
    });
  }
  return order;
}
