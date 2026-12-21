// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ancestors,
  isFunction,
  memberName,
  type Node,
  type NodeOf,
  type Rule,
  stringValue
} from "../syntax.ts";

type Assertion = { call: Node; subject: string; weak: boolean };

const isWeak = (matcher: string | undefined, negated: boolean) =>
  negated
    ? matcher === "toBeUndefined" || matcher === "toBeNull"
    : matcher === "toBeDefined" || matcher === "toBeTruthy";

/** `a.b` for the member expression `a.b`, with plain names only. */
function nameOf(node: Node): string {
  if (node.type === "Identifier") return node.name;
  return node.type === "MemberExpression"
    ? `${nameOf(node.object)}.${memberName(node) ?? "?"}`
    : "?";
}

/** `expect` or `expect.soft` */
const isExpect = (callee: Node) => /^expect(?:\.soft)?$/.test(nameOf(callee));

/** `it(`, `test(` and their modifiers (`.only`, `.each(…)(`, `.skipIf(…)(`). */
function declaresCase(callee: Node): boolean {
  switch (callee.type) {
    case "Identifier":
      return callee.name === "it" || callee.name === "test";
    case "MemberExpression":
      return declaresCase(callee.object);
    case "CallExpression":
      return declaresCase(callee.callee);
    case "TaggedTemplateExpression":
      return declaresCase(callee.tag);
    default:
      return false;
  }
}

/** The test case callback around `node`, else the nearest function, else the file. */
function scopeOf(node: Node): Node | undefined {
  const functions = [...ancestors(node)].filter(isFunction);
  return (
    functions.find(
      ({ parent }) =>
        parent.type === "CallExpression" && declaresCase(parent.callee)
    ) ?? functions[0]
  );
}

function reads(other: string, subject: string): boolean {
  const escaped = subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w$.])${escaped}(?![\\w$])`).test(other);
}

/**
 * A test whose only claim is that a value exists passes for every wrong value:
 * `expect(order).toBeDefined()` is green when the order has the wrong total,
 * the wrong lines and the wrong status. See `.claude/rules/testing.md` → Never.
 *
 * Reports `expect(x).toBeDefined()`, `.toBeTruthy()`, `.not.toBeUndefined()`
 * and `.not.toBeNull()` when no other assertion in the same test case reads
 * `x`; one that does makes the weak one a guard, which is allowed. Reports a
 * test file that asserts nothing: no `expect`, `expectTypeOf`, `assertType` or
 * `assert` import.
 */
export const testWeakAssertion: Rule = {
  create(context) {
    const { sourceCode } = context;
    const byScope = new Map<Node | undefined, Assertion[]>();
    let asserts = false;

    /** `expect(x).m()`, `expect(x).not.m()`, `await expect(x).resolves.m()`. */
    const assertionOf = (
      call: NodeOf<"CallExpression">
    ): Assertion | undefined => {
      if (call.callee.type !== "MemberExpression") return;
      let target: Node = call.callee.object;
      let negated = false;
      while (target.type === "MemberExpression") {
        const name = memberName(target);
        if (name === "not") negated = !negated;
        else if (name !== "resolves" && name !== "rejects") return;
        target = target.object;
      }
      if (target.type !== "CallExpression" || !isExpect(target.callee)) return;
      const [value] = target.arguments;
      if (!value) return;
      return {
        call,
        // `a?.b!.c` and `a.b.c` read the same value.
        subject: sourceCode
          .getText(value)
          .replace(/\s+/g, "")
          .replace(/\?\./g, ".")
          .replace(/!(?=[.[)]|$)/g, ""),
        weak: isWeak(memberName(call.callee), negated)
      };
    };

    return {
      ImportDeclaration(node) {
        asserts ||=
          /^(?:node:)?assert(?:\/strict)?$/.test(
            stringValue(node.source) ?? ""
          ) || node.specifiers.some(({ local }) => /^assert/.test(local.name));
      },
      CallExpression(node) {
        asserts ||= /^(?:expect|expectTypeOf|assertType)\b/.test(
          nameOf(node.callee)
        );
        const assertion = assertionOf(node);
        if (!assertion) return;
        const scope = scopeOf(node);
        byScope.set(scope, [...(byScope.get(scope) ?? []), assertion]);
      },
      "Program:exit"(program) {
        if (!asserts)
          context.report({
            node: program,
            message:
              "This test file asserts nothing: no `expect`, and no `assert` import. Assert the value the code must produce, with `toEqual`, or delete the file (.claude/rules/testing.md)"
          });
        for (const assertions of byScope.values())
          for (const { call, subject, weak } of assertions) {
            if (!weak) continue;
            if (assertions.some((a) => !a.weak && reads(a.subject, subject)))
              continue;
            context.report({
              node: call,
              message:
                "This only proves the value exists. Assert the value the code must produce, with `toEqual` (.claude/rules/testing.md → Do)"
            });
          }
      }
    };
  }
};
