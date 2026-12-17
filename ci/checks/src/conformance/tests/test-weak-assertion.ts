// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StaticImport } from "oxc-parser";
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
 * A test whose only claim is that a value exists passes for every wrong
 * value: `expect(order).toBeDefined()` is green when the order has the wrong
 * total, the wrong lines and the wrong status. See `.claude/rules/testing.md`
 * → Never.
 *
 * Fails `expect(x).toBeDefined()`, `.toBeTruthy()`, `.not.toBeUndefined()` and
 * `.not.toBeNull()` when no other assertion in the same test case reads `x`:
 * one whose subject is `x`, starts with `x.` / `x[`, or passes `x` along
 * (`expect(total(x)).toBe(3)`). Such a following assertion makes the weak one a
 * guard, which is allowed. The test case is the `it`/`test` callback around
 * the call; outside one, the nearest function, else the file.
 *
 * Fails a test file with no `expect` call, no `expectTypeOf`/`assertType`, and
 * no `assert` import: it asserts nothing.
 *
 * It reads the parsed tree, so an `expect(` inside a string or a comment
 * neither counts nor fails.
 */
export const testWeakAssertion = defineCheck({
  files: (root) => loadTestFiles(root, ["apps", "packages", "ci", "tests"]),
  id: "test-weak-assertion",
  description:
    "A test asserts the value the code produces, not only that one exists; a test file asserts something",
  provenance: {
    deprecates:
      "expect(x).toBeDefined() / toBeTruthy() / not.toBeNull() as the only assertion on x, and test files with no assertion",
    replacedBy:
      "expect(x).toEqual(<the value the code must produce>) (.claude/rules/testing.md → Do)",
    since: "2026-12-03",
    guards: {
      rule: ".claude/rules/testing.md",
      reason:
        "An existence check passes for every wrong value, so the test stays green while the behaviour it names is broken."
    }
  },
  rule() {
    const message =
      "This only proves the value exists. Assert the value the code must produce, with `toEqual` (.claude/rules/testing.md → Do)";
    const emptyMessage =
      "This test file asserts nothing: no `expect`, and no `assert` import. Assert the value the code must produce, with `toEqual`, or delete the file (.claude/rules/testing.md)";

    const weak = (matcher: string, negated: boolean) =>
      negated
        ? matcher === "toBeUndefined" || matcher === "toBeNull"
        : matcher === "toBeDefined" || matcher === "toBeTruthy";

    const isExpect = (callee: Node) =>
      (callee.type === "Identifier" && callee.name === "expect") ||
      (isNamedMember(callee) &&
        callee.object.type === "Identifier" &&
        callee.object.name === "expect" &&
        callee.property.name === "soft");

    // `expect(x).m()`, `expect(x).not.m()`, `await expect(x).resolves.m()`.
    type Assertion = { call: Node; subject: string; weak: boolean };
    const assertionOf = (
      node: Node,
      contents: string
    ): Assertion | undefined => {
      if (node.type !== "CallExpression" || !isNamedMember(node.callee))
        return undefined;
      const matcher = node.callee.property.name;
      let target = node.callee.object;
      let negated = false;
      while (isNamedMember(target)) {
        const name = target.property.name;
        if (name === "not") negated = !negated;
        else if (name !== "resolves" && name !== "rejects") return undefined;
        target = target.object;
      }
      if (target.type !== "CallExpression" || !isExpect(target.callee))
        return undefined;
      const [value] = target.arguments;
      if (!value) return undefined;
      return {
        call: node,
        // `a?.b!.c` and `a.b.c` read the same value.
        subject: contents
          .slice(value.start, value.end)
          .replace(/\s+/g, "")
          .replace(/\?\./g, ".")
          .replace(/!(?=[.[)]|$)/g, ""),
        weak: weak(matcher, negated)
      };
    };

    const isFunction = (node: Node) =>
      node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression" ||
      node.type === "FunctionDeclaration";

    // `it(`, `test(` and their modifiers (`.only`, `.each(…)(`, `.skipIf(…)(`).
    const declaresCase = (callee: Node): boolean => {
      if (callee.type === "Identifier")
        return callee.name === "it" || callee.name === "test";
      if (isNamedMember(callee)) return declaresCase(callee.object);
      if (callee.type === "CallExpression") return declaresCase(callee.callee);
      if (callee.type === "TaggedTemplateExpression")
        return declaresCase(callee.tag);
      return false;
    };

    // The test case callback around a call, else the nearest function, else
    // the file.
    const scopeOf = (ancestors: Node[]): Node | undefined => {
      let nearestFunction: Node | undefined;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const node = ancestors[i];
        if (!node || !isFunction(node)) continue;
        nearestFunction ??= node;
        const parent = ancestors[i - 1];
        if (
          parent?.type === "CallExpression" &&
          parent.arguments.some((argument) => argument === node) &&
          declaresCase(parent.callee)
        )
          return node;
      }
      return nearestFunction ?? ancestors[0];
    };

    const readsSubject = (other: string, subject: string) => {
      const escaped = subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![\\w$.])${escaped}(?![\\w$])`).test(other);
    };

    const assertsNothing = (program: Node, imports: StaticImport[]) => {
      if (
        imports.some(
          (i) =>
            /^(node:)?assert(\/strict)?$/.test(i.moduleRequest.value) ||
            i.entries.some((e) => /^assert/.test(e.localName.value))
        )
      )
        return false;
      let asserts = false;
      walk(program, (node) => {
        if (asserts) return false;
        if (node.type !== "CallExpression") return;
        let callee: Node = node.callee;
        while (isNamedMember(callee)) callee = callee.object;
        if (
          callee.type === "Identifier" &&
          /^(expect|expectTypeOf|assertType)$/.test(callee.name)
        )
          asserts = true;
      });
      return !asserts;
    };

    return (file, contents) => {
      const { program, module } = parseTypescript(file, contents);
      if (assertsNothing(program, module.staticImports)) {
        return [
          { file, line: 1, snippet: "no-assertion", message: emptyMessage }
        ];
      }
      if (!/toBeDefined|toBeTruthy|toBeUndefined|toBeNull/.test(contents))
        return [];

      const byScope = new Map<Node | undefined, Assertion[]>();
      walk(program, (node, ancestors) => {
        const assertion = assertionOf(node, contents);
        if (!assertion) return;
        const scope = scopeOf(ancestors);
        const list = byScope.get(scope) ?? [];
        list.push(assertion);
        byScope.set(scope, list);
      });

      const violations: Violation[] = [];
      for (const assertions of byScope.values()) {
        for (const { call, subject, weak: isWeak } of assertions) {
          if (!isWeak) continue;
          const guarded = assertions.some(
            (other) => !other.weak && readsSubject(other.subject, subject)
          );
          if (guarded) continue;
          violations.push({
            file,
            line: lineOf(contents, call.start),
            snippet: contents.slice(call.start, call.end).replace(/\s+/g, " "),
            message
          });
        }
      }
      return violations.sort((a, b) => a.line - b.line);
    };
  }
});
