// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Node } from "oxc-parser";
import { defineCheck, type Violation } from "../../check";
import { typescript } from "../../sources/inputs";
import { parseTypescript, walk } from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// An amount on screen is <Money> (or <MoneyText> for a formatter a parent
// passes down): a formatted string cannot dim its decimals, keep its digits
// tabular or show the true minus sign. Strings remain right where JSX cannot
// go — aria-labels, toasts, translated sentences, chart axes, CSV — and none
// of those is a JSX child, so a child is the one place to look.
export const noCurrencyStringInJsx = defineCheck({
  files: typescript,
  id: "no-currency-string-in-jsx",
  description:
    "Render an on-screen amount with <Money>, not a currency formatter's string as a JSX child",
  provenance: {
    deprecates:
      "{formatter.format(amount)} and {formatMoney(…)} rendered as JSX children or table cells",
    replacedBy:
      "<Money value currency /> (~/components/Money), or <MoneyText formatter /> (@carbon/react)",
    since: "2026-11-30",
    guards: {
      rule: ".claude/rules/numeric-precision.md",
      reason:
        "a string amount renders without the dimmed decimals, tabular digits and true minus sign every other amount has"
    }
  },
  rule() {
    // What a currency formatter is bound from: the hook, or a raw currency
    // Intl.NumberFormat (the kinds, or a bare `style: "currency"`).
    const currencyInit =
      /^\s*useCurrencyFormatter\(|new Intl\.NumberFormat\([\s\S]*(style:\s*["']currency["']|moneyFormatOptions\(|rateFormatOptions\(|INPUT_FORMAT\.(money|rate)\()/;

    // Elements whose children must be text: a translated sentence keeps its
    // placeholders, and <option> / SVG text cannot hold a <span>.
    const textOnly = new Set(["Trans", "option", "text", "tspan", "title"]);

    // What renders the amount it is given: a choice, parentheses, or a string
    // built around it. A tagged template (t`…`) is a translated sentence.
    const passthrough = new Set([
      "ConditionalExpression",
      "LogicalExpression",
      "ParenthesizedExpression",
      "TSAsExpression",
      "TSNonNullExpression",
      "BinaryExpression",
      "TemplateLiteral"
    ]);

    const message =
      "Render the amount with <Money value currency /> (or <MoneyText formatter /> for a formatter passed down): a formatted string cannot dim its decimals or show the true minus sign";

    return (file, contents) => {
      if (!file.endsWith(".tsx")) return [];
      const { program } = parseTypescript(file, contents);
      const source = (node: Node) => contents.slice(node.start, node.end);

      // Bound by name: the same name passed down as a prop is the same formatter.
      const formatters = new Set<string>();
      walk(program, (node) => {
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          node.init &&
          currencyInit.test(source(node.init))
        )
          formatters.add(node.id.name);
      });

      // A local helper that returns a formatter's string, one hop:
      // `const money = (n) => formatter.format(n)`.
      const helpers = new Set<string>();

      const isCurrencyString = (node: Node): boolean => {
        if (node.type !== "CallExpression") return false;
        const callee = node.callee;
        if (callee.type === "Identifier")
          return callee.name === "formatMoney" || helpers.has(callee.name);
        return (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.property.type === "Identifier" &&
          callee.property.name === "format" &&
          callee.object.type === "Identifier" &&
          formatters.has(callee.object.name)
        );
      };

      // What a function returns: its expression body, or its return statements.
      const returned = (fn: Node): Node[] => {
        if (
          fn.type !== "ArrowFunctionExpression" &&
          fn.type !== "FunctionExpression" &&
          fn.type !== "FunctionDeclaration"
        )
          return [];
        if (fn.body?.type !== "BlockStatement") return fn.body ? [fn.body] : [];
        const out: Node[] = [];
        walk(fn.body, (inner) => {
          if (inner !== fn.body && /Function/.test(inner.type)) return false;
          if (inner.type === "ReturnStatement" && inner.argument)
            out.push(inner.argument);
        });
        return out;
      };
      const returnsCurrencyString = (expr: Node): boolean => {
        let found = false;
        walk(expr, (node, ancestors) => {
          const parent = ancestors[ancestors.length - 1];
          if (parent?.type === "ConditionalExpression" && parent.test === node)
            return false;
          if (isCurrencyString(node)) {
            found = true;
            return false;
          }
          if (node.type === "BinaryExpression" && node.operator !== "+")
            return false;
          if (node !== expr && !passthrough.has(node.type)) return false;
        });
        return found;
      };
      walk(program, (node) => {
        const fn =
          node.type === "FunctionDeclaration"
            ? node
            : node.type === "VariableDeclarator" && node.init
              ? node.init.type === "CallExpression" &&
                node.init.callee.type === "Identifier" &&
                node.init.callee.name === "useCallback"
                ? node.init.arguments[0]
                : node.init
              : null;
        const name =
          node.type === "FunctionDeclaration"
            ? node.id?.name
            : node.type === "VariableDeclarator" &&
                node.id.type === "Identifier"
              ? node.id.name
              : undefined;
        if (fn && name && returned(fn as Node).some(returnsCurrencyString))
          helpers.add(name);
      });

      const violations: Violation[] = [];
      const report = (node: Node) =>
        violations.push({
          file,
          line: lineOf(contents, node.start),
          snippet: source(node).split("\n")[0]?.trim() ?? "",
          message
        });

      // Reports a currency string `rendered` reaches through ?:, ||, ??, `+`,
      // a template and parentheses; a condition is read, not rendered.
      const findRendered = (rendered: Node) =>
        walk(rendered, (node, ancestors) => {
          const parent = ancestors[ancestors.length - 1];
          if (parent?.type === "ConditionalExpression" && parent.test === node)
            return false;
          if (
            parent?.type === "LogicalExpression" &&
            parent.operator === "&&" &&
            parent.left === node
          )
            return false;
          if (isCurrencyString(node)) {
            report(node);
            return false;
          }
          if (node.type === "TaggedTemplateExpression") return false;
          if (node.type === "BinaryExpression" && node.operator !== "+")
            return false;
          if (node !== rendered && !passthrough.has(node.type)) return false;
        });

      walk(program, (node, ancestors) => {
        if (node.type === "JSXElement") {
          const name = node.openingElement.name;
          if (name.type === "JSXIdentifier" && textOnly.has(name.name))
            return false;
        }
        if (node.type === "JSXExpressionContainer") {
          const parent = ancestors[ancestors.length - 1];
          if (parent?.type === "JSXElement" || parent?.type === "JSXFragment")
            findRendered(node.expression);
          return;
        }
        // A table column's `cell` renders what it returns.
        if (
          node.type === "Property" &&
          node.key.type === "Identifier" &&
          node.key.name === "cell" &&
          node.value.type === "ArrowFunctionExpression"
        ) {
          const body = node.value.body;
          if (body.type !== "BlockStatement") findRendered(body);
          else
            walk(body, (inner) => {
              if (
                inner.type === "ArrowFunctionExpression" ||
                inner.type === "FunctionExpression" ||
                inner.type === "FunctionDeclaration"
              )
                return false;
              if (inner.type === "ReturnStatement" && inner.argument)
                findRendered(inner.argument);
            });
        }
      });
      return violations;
    };
  }
});
