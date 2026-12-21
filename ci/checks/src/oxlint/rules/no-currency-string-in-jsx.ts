// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ancestors,
  isFunction,
  memberName,
  type Node,
  type NodeOf,
  returnsOf,
  type Rule,
  variableOf
} from "../syntax.ts";

type Call = NodeOf<"CallExpression">;

const currencyInit =
  /^\s*useCurrencyFormatter\(|new Intl\.NumberFormat\([\s\S]*(?:style:\s*["']currency["']|moneyFormatOptions\(|rateFormatOptions\(|INPUT_FORMAT\.(?:money|rate)\()/;
const formatterBinding =
  /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*((?:useCurrencyFormatter|new Intl\.NumberFormat)\([^;]*)/g;

// Elements whose children must be text: a translated sentence keeps its
// placeholders, and <option> / SVG text cannot hold a <span>.
const textOnly = new Set(["Trans", "option", "text", "tspan", "title"]);

const isTextOnly = (node: Node) =>
  node.type === "JSXElement" &&
  node.openingElement.name.type === "JSXIdentifier" &&
  textOnly.has(node.openingElement.name.name);

/** The function a name holds: `function f`, `const f = () => …`, or `const f = useCallback(() => …, deps)`. */
function helperFunction(node: Node | undefined) {
  if (node?.type === "FunctionDeclaration") return node;
  if (node?.type !== "VariableDeclarator" || !node.init) return;
  const { init } = node;
  const held =
    init.type === "CallExpression" &&
    init.callee.type === "Identifier" &&
    init.callee.name === "useCallback"
      ? init.arguments[0]
      : init;
  return held && isFunction(held) ? held : undefined;
}

/**
 * The calls whose result `node` renders: through a choice, `||` / `??`, the
 * right of `&&`, a `+` or an untagged template, and casts.
 */
function renderedCalls(node: Node): Call[] {
  switch (node.type) {
    case "ConditionalExpression":
      return [node.consequent, node.alternate].flatMap(renderedCalls);
    case "LogicalExpression":
      return node.operator === "&&"
        ? renderedCalls(node.right)
        : [node.left, node.right].flatMap(renderedCalls);
    case "BinaryExpression":
      return node.operator === "+"
        ? [node.left, node.right].flatMap(renderedCalls)
        : [];
    case "TemplateLiteral":
      return node.expressions.flatMap(renderedCalls);
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "ChainExpression":
      return renderedCalls(node.expression);
    case "CallExpression":
      return [node];
    default:
      return [];
  }
}

/** A table column's `cell: (…) => …` arrow. */
const isCellRenderer = (fn: Node | undefined) =>
  fn?.type === "ArrowFunctionExpression" &&
  fn.parent.type === "Property" &&
  fn.parent.key.type === "Identifier" &&
  fn.parent.key.name === "cell";

/**
 * An amount on screen is `<Money>` (or `<MoneyText>` for a formatter passed
 * down), not a currency formatter's string. A string cannot dim its decimals,
 * keep its digits tabular or show the true minus sign. Strings stay right where
 * JSX cannot go (attributes, toasts, `t` and `<Trans>` sentences, chart axes,
 * CSV), and none of those is a JSX child or a table cell, so those are the
 * places it reads. See `.claude/rules/numeric-precision.md`.
 *
 * A formatter is found through its binding. One that arrives as a parameter (a
 * prop) counts when the file binds a currency formatter under the same name,
 * which is how a parent passes it down. A local helper that returns the string
 * (`const money = (n) => f.format(n)`) counts, one call deep.
 *
 * Not seen: a formatter renamed on its way in from another file, a string first
 * held in a variable, a destructured `format`, one a callback returns
 * (`rows.map((n) => f.format(n))`) or an array holds, one passed as a prop, and
 * a column's `footer`.
 */
export const noCurrencyStringInJsx: Rule = {
  create(context) {
    const { sourceCode } = context;

    let named: Set<string | undefined> | undefined;
    /** The names the file binds to a currency formatter. */
    const formatterNames = () =>
      (named ??= new Set(
        [...sourceCode.text.matchAll(formatterBinding)]
          .filter(([, , init]) => currencyInit.test(init ?? ""))
          .map(([, name]) => name)
      ));

    const isCurrencyFormatter = (node: Node) => {
      if (node.type !== "Identifier") return false;
      const definition = variableOf(context, node, node.name)?.defs[0];
      if (definition?.type === "Parameter")
        return formatterNames().has(node.name);
      const declared = definition?.node as Node | undefined;
      return (
        declared?.type === "VariableDeclarator" &&
        declared.init !== null &&
        currencyInit.test(sourceCode.getText(declared.init))
      );
    };

    const isFormatCall = ({ callee }: Call) =>
      callee.type === "Identifier"
        ? callee.name === "formatMoney"
        : callee.type === "MemberExpression" &&
          memberName(callee) === "format" &&
          isCurrencyFormatter(callee.object);

    const isHelperCall = (call: Call) => {
      if (call.callee.type !== "Identifier") return false;
      const variable = variableOf(context, call, call.callee.name);
      const fn = helperFunction(variable?.defs[0]?.node as Node | undefined);
      return (
        fn !== undefined &&
        returnsOf(context, fn).flatMap(renderedCalls).some(isFormatCall)
      );
    };

    const check = (rendered: Node) => {
      for (const call of renderedCalls(rendered))
        if (isFormatCall(call) || isHelperCall(call))
          context.report({
            node: call,
            message:
              "Render the amount with <Money value currency /> (or <MoneyText formatter /> for a formatter passed down): a formatted string cannot dim its decimals or show the true minus sign"
          });
    };

    return {
      JSXExpressionContainer(node) {
        const { parent } = node;
        const isChild =
          parent.type === "JSXElement" || parent.type === "JSXFragment";
        if (isChild && !ancestors(node).some(isTextOnly))
          check(node.expression);
      },
      ArrowFunctionExpression(node) {
        if (isCellRenderer(node) && node.body.type !== "BlockStatement")
          check(node.body);
      },
      ReturnStatement(node) {
        if (node.argument && isCellRenderer(ancestors(node).find(isFunction)))
          check(node.argument);
      }
    };
  }
};
