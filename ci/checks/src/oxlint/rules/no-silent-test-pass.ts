// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  isFunction,
  memberName,
  type Node,
  type NodeOf,
  type Rule
} from "../syntax.ts";

type Guard = NodeOf<"IfStatement">;

// Modifiers chained onto `it`/`test` that still declare a case. The ones in
// argModifiers take their own arguments before the case's
// (`it.each(rows)(…)`, `it.each`table`(…)`, `it.skipIf(c)(…)`).
const modifiers = new Set([
  "only",
  "skip",
  "todo",
  "fails",
  "concurrent",
  "sequential"
]);
const argModifiers = new Set(["each", "for", "skipIf", "runIf"]);

/** `it.extend(…)`, `test.describe` and `regex.test` declare no case. */
function declaresCase(callee: Node, names: ReadonlySet<string>): boolean {
  if (callee.type === "Identifier") return names.has(callee.name);
  if (callee.type === "MemberExpression")
    return (
      modifiers.has(memberName(callee) ?? "") &&
      declaresCase(callee.object, names)
    );
  const configured =
    callee.type === "CallExpression"
      ? callee.callee
      : callee.type === "TaggedTemplateExpression"
        ? callee.tag
        : undefined;
  return (
    configured?.type === "MemberExpression" &&
    argModifiers.has(memberName(configured) ?? "") &&
    declaresCase(configured.object, names)
  );
}

const isNullish = (node: Node) =>
  (node.type === "Literal" && node.raw === "null") ||
  (node.type === "Identifier" && node.name === "undefined");

function testsMissing(condition: Node): boolean {
  if (condition.type === "UnaryExpression") return condition.operator === "!";
  if (condition.type === "LogicalExpression")
    return (
      condition.operator !== "??" &&
      (testsMissing(condition.left) || testsMissing(condition.right))
    );
  if (condition.type !== "BinaryExpression") return false;
  const { left, operator, right } = condition;
  if (!/^[=!]==?$/.test(operator)) return false;
  // `x != null` tests for presence, yet it counts: a test has no reason to
  // return early on either.
  if (isNullish(left) || isNullish(right)) return true;
  if (operator.startsWith("!") || right.type !== "Literal") return false;
  return (
    (left.type === "UnaryExpression" &&
      left.operator === "typeof" &&
      right.value === "undefined") ||
    (memberName(left) === "length" && right.value === 0)
  );
}

function returnsNothing(statement: Node): boolean {
  const only =
    statement.type === "BlockStatement" && statement.body.length === 1
      ? statement.body[0]
      : statement;
  return only?.type === "ReturnStatement" && only.argument === null;
}

/** `x` in `expect(x).toBe(…)` or `await expect(x).resolves…`. */
function expectedValue(node: Node): Node | undefined {
  switch (node.type) {
    case "CallExpression":
      return node.callee.type === "Identifier" && node.callee.name === "expect"
        ? node.arguments[0]
        : expectedValue(node.callee);
    case "AwaitExpression":
      return expectedValue(node.argument);
    case "MemberExpression":
      return expectedValue(node.object);
    case "ChainExpression":
      return expectedValue(node.expression);
  }
}

/**
 * vitest reports a case whose callback returns before asserting as PASSED:
 * `cancel-job.test.ts` wrapped its cases in `cancelTest`, which ran
 * `it(name, async () => { if (!caller) return; … })`, and with no local stack
 * all five went green unrun.
 *
 * Reports a bare `return` guarded by a test that a value is missing, at the
 * top level of a test case's callback or in a `try`/`catch`/`finally` block
 * there. A case is an `it(` or `test(` with any modifier chain, or a call of a
 * `(name, fn)` wrapper declared in the same file whose body declares a case.
 * Hooks, `describe` and functions nested inside the callback are not read. See
 * `.claude/rules/testing.md` → Integration tests.
 */
export const noSilentTestPass: Rule = {
  create(context) {
    const { sourceCode } = context;

    // `expect(result.ok).toBe(true); if (!result.ok) return;` narrows a type:
    // the assertion just before it throws first, so the return is never
    // reached in a passing test.
    const narrowsJustAsserted = (condition: Node, before: Node | undefined) => {
      if (condition.type !== "UnaryExpression" || condition.operator !== "!")
        return false;
      if (before?.type !== "ExpressionStatement") return false;
      const asserted = expectedValue(before.expression);
      return (
        asserted !== undefined &&
        sourceCode.getText(asserted) === sourceCode.getText(condition.argument)
      );
    };

    const guardsIn = (body: NodeOf<"BlockStatement">): Guard[] => {
      const guards: Guard[] = [];
      let before: Node | undefined;
      for (const statement of body.body) {
        // A database test releases its connection in a `finally`.
        if (statement.type === "TryStatement") {
          const { block, handler, finalizer } = statement;
          for (const part of [block, handler?.body, finalizer])
            if (part) guards.push(...guardsIn(part));
        }
        let branch: Node | null = statement;
        while (branch?.type === "IfStatement") {
          if (
            testsMissing(branch.test) &&
            returnsNothing(branch.consequent) &&
            !narrowsJustAsserted(branch.test, before)
          )
            guards.push(branch);
          // No statement runs just before an `else if`.
          before = undefined;
          branch = branch.alternate;
        }
        before = statement;
      }
      return guards;
    };

    const guards = new Map<Node, Guard[]>();
    const calls: NodeOf<"CallExpression">[] = [];
    const named: { name: string; fn: Node }[] = [];

    const readCallback = (
      fn: NodeOf<"ArrowFunctionExpression"> | NodeOf<"FunctionExpression">
    ) => {
      const found = fn.body?.type === "BlockStatement" ? guardsIn(fn.body) : [];
      if (found.length > 0) guards.set(fn, found);
    };

    /** `it`, `test` and the file's own wrappers, and the wrappers of those. */
    const caseNames = () => {
      const names = new Set(["it", "test"]);
      for (let size = 0; size !== names.size;) {
        size = names.size;
        for (const { name, fn } of named)
          if (
            calls.some(
              (call) =>
                fn.range[0] <= call.range[0] &&
                call.range[1] <= fn.range[1] &&
                declaresCase(call.callee, names)
            )
          )
            names.add(name);
      }
      return names;
    };

    return {
      ArrowFunctionExpression: readCallback,
      FunctionExpression: readCallback,
      FunctionDeclaration(node) {
        if (node.id) named.push({ name: node.id.name, fn: node });
      },
      VariableDeclarator({ id, init }) {
        if (id.type === "Identifier" && init && isFunction(init))
          named.push({ name: id.name, fn: init });
      },
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        if (guards.size === 0) return;
        const names = caseNames();
        for (const call of calls) {
          if (!declaresCase(call.callee, names)) continue;
          for (const guard of call.arguments.flatMap(
            (callback) => guards.get(callback) ?? []
          ))
            context.report({
              node: guard,
              message:
                "A test that returns early passes without running: use `it.skipIf(!x)(…)`, or a fixture that skips, so it reports skipped, or assert the value exists (.claude/rules/testing.md → Integration tests)"
            });
        }
      }
    };
  }
};
