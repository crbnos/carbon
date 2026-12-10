// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Node, parseTypescript, walk } from "./sources/syntax";

// A test earns its place when it catches a mistake no other test catches.
// The mistakes are mutants: small edits to the code under test (a flipped
// comparison, an emptied body, a dropped filter). A test that kills no mutant
// the rest of the suite does not also kill is redundant, and one that kills no
// mutant at all checks nothing in the code it imports. The CLI
// (`scripts/test-weight.ts`) runs the mutants against the tests.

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

const titleOf = (node: Node | undefined): string | null =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? (node.quasis[0]?.value.cooked ?? null)
      : null;

const MODIFIERS = new Set([
  "skip",
  "only",
  "concurrent",
  "sequential",
  "todo",
  "fails"
]);

/** A test a file declares: its full name and where its call is in the source. */
export type TestDecl = {
  name: string;
  /** The describe titles and the test's own, outermost first. */
  parts: string[];
  /** An `it.each` template, whose `%s` and `$name` stand for each case. */
  each: boolean;
  start: number;
  end: number;
};

/**
 * Every test a file declares, by the full name vitest reports: the describe
 * titles and the test's own, joined by spaces. An `it.each` test is its title
 * template; `matchesTemplate` matches the cases vitest names from it.
 */
export function testNamesOf(file: string, source: string): string[] {
  return testsOf(file, source).map((t) => t.name);
}

/** `testNamesOf`, with each test's range in `source`. */
export function testsOf(file: string, source: string): TestDecl[] {
  const names: TestDecl[] = [];
  const visit = (statements: Node[], prefix: string[]) => {
    for (const st of statements) {
      if (
        st.type !== "ExpressionStatement" ||
        st.expression.type !== "CallExpression"
      ) {
        continue;
      }
      const call = st.expression;
      const callee = call.callee;
      const each =
        callee.type === "CallExpression" &&
        callee.callee.type === "MemberExpression" &&
        callee.callee.property.type === "Identifier" &&
        callee.callee.property.name === "each";
      // `describe.skip(…)`, `it.only(…)`, `describe.concurrent(…)` name the
      // same blocks as the bare call.
      const head = each
        ? callee.type === "CallExpression" &&
          callee.callee.type === "MemberExpression"
          ? callee.callee.object
          : null
        : callee.type === "MemberExpression" &&
            callee.property.type === "Identifier" &&
            MODIFIERS.has(callee.property.name)
          ? callee.object
          : callee;
      const name = head?.type === "Identifier" ? head.name : null;
      const title = titleOf(call.arguments[0]);
      if (!name || title === null) continue;
      if (name === "describe" && !each) {
        // `describe(title, fn)` or `describe(title, options, fn)`.
        const fn = call.arguments
          .slice(1)
          .find(
            (arg) =>
              arg.type === "ArrowFunctionExpression" ||
              arg.type === "FunctionExpression"
          );
        if (
          fn &&
          (fn.type === "ArrowFunctionExpression" ||
            fn.type === "FunctionExpression") &&
          fn.body?.type === "BlockStatement"
        ) {
          visit(fn.body.body, [...prefix, title]);
        }
      } else if (name === "it" || name === "test") {
        names.push({
          name: [...prefix, title].join(" "),
          parts: [...prefix, title],
          each,
          start: call.start,
          end: call.end
        });
      }
    }
  };
  visit((parseTypescript(file, source).program as { body: Node[] }).body, []);
  return names;
}

/** `title` as a regex source; an `it.each` template's `%s` and `$name` match any case. */
const titlePattern = (title: string, each: boolean): string => {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return each
    ? escaped.replace(/%[sdifjo#%]|\\\$[\w.]+/g, "[\\s\\S]*")
    : escaped;
};

/**
 * Whether vitest's name for a test comes from `template`: the same name, or,
 * for an `it.each` template (`each`), one of its cases.
 */
export function matchesTemplate(
  template: string,
  name: string,
  each = true
): boolean {
  return new RegExp(`^${titlePattern(template, each)}$`).test(name);
}

/**
 * A vitest `-t` pattern that selects exactly one test, or every case of an
 * `it.each` template. Vitest matches `-t` against the titles joined by " > ",
 * while its JSON report joins them by spaces. Only the test's own title is a
 * template; its describe titles are read as written.
 */
export function namePattern(parts: string[], each = true): string {
  const last = parts.length - 1;
  return `^${parts.map((part, i) => titlePattern(part, each && i === last)).join(" > ")}$`;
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

/** Tests `head` declares that `base` did not: the ones a change adds. */
export function newTestNames(base: string[], head: string[]): string[] {
  const before = new Set(base);
  return head.filter((name) => !before.has(name));
}

/**
 * The passing tests a new test is judged against: every test that was already
 * there, and the new tests (`added`, by file) that have earned their place.
 * Judged so, the tests the check fails can all be deleted at once: what each
 * catches stays caught by tests that stay.
 */
export function judgedAgainst(
  passing: string[],
  added: Map<string, { name: string; each: boolean }[]>,
  earned: Set<string>
): string[] {
  return passing.filter((id) => {
    const [file, ...rest] = id.split(" :: ");
    const name = rest.join(" :: ");
    const test = (added.get(file as string) ?? []).find((t) =>
      matchesTemplate(t.name, name, t.each)
    );
    return test === undefined || earned.has(`${file} :: ${test.name}`);
  });
}
