// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Node, parseTypescript } from "../sources/syntax";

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

/** Tests `head` declares that `base` did not: the ones a change adds. */
export function newTestNames(base: string[], head: string[]): string[] {
  const before = new Set(base);
  return head.filter((name) => !before.has(name));
}
