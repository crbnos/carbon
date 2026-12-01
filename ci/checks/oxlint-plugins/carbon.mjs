// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// route-action-shape: an ERP route writes only through a service function.
// A write in a route is logic the API and MCP cannot reach: a tool named like
// the button does less than the button. Only calls that are certainly writes
// match; `.rpc()` reads as often as it writes.
//
// Deprecates: a route action that composes writes itself.
// Replaced by: one defineServiceFn per operation, called through authorize(request).
// Since: 2026-10-15.

const POSTINGS = new Set([
  "invokePosting",
  "invokePostingOrThrow",
  "invokeCreate"
]);
const KYSELY_WRITES = new Set(["insertInto", "updateTable", "deleteFrom"]);
const CLIENT_WRITES = new Set(["insert", "upsert", "update", "delete"]);

/** The name of `x.name`, or null for anything else (`x[name]` included). */
function propertyName(node) {
  if (node.type !== "MemberExpression" || node.computed) return null;
  return node.property.type === "Identifier" ? node.property.name : null;
}

/** `<client>.from(<table>)` */
function isFromCall(node) {
  return (
    node.type === "CallExpression" &&
    node.arguments.length === 1 &&
    propertyName(node.callee) === "from"
  );
}

function isWrite(callee) {
  if (callee.type === "Identifier") return POSTINGS.has(callee.name);
  const name = propertyName(callee);
  if (KYSELY_WRITES.has(name)) return true;
  return CLIENT_WRITES.has(name) && isFromCall(callee.object);
}

const routeActionShape = {
  meta: {
    type: "problem",
    docs: {
      description: "An ERP route writes only through a service function"
    }
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isWrite(node.callee)) return;
        context.report({
          node: node.callee,
          message:
            "Move this write into a service function (defineServiceFn in the module's .server.ts) and call it from the route."
        });
      }
    };
  }
};

// no-currency-string-in-jsx: an amount on screen is <Money> (or <MoneyText>
// for a formatter passed down), not a currency formatter's string. A string
// cannot dim its decimals, keep its digits tabular or show the true minus sign.
// Strings stay right where JSX cannot go (attributes, toasts, `t` and <Trans>
// sentences, chart axes, CSV), and none of those is a JSX child or a table
// cell, so those are the places it reads.
//
// A formatter is found through its binding: a variable bound to
// `useCurrencyFormatter(…)` or to a currency `Intl.NumberFormat`. One that
// arrives as a parameter (a prop) counts when the file binds a currency
// formatter under the same name, which is how a parent passes it down; one
// renamed on the way, or passed in from another file, is not seen. A local
// helper that returns the string (`const money = (n) => f.format(n)`) counts,
// one call deep.
//
// Not seen either: a string first held in a variable, a destructured `format`,
// one a callback returns (`rows.map((n) => f.format(n))`) or an array holds,
// one passed as a prop, and a column's `footer`.
//
// Deprecates: {formatter.format(amount)} rendered as a JSX child or a cell.
// Replaced by: <Money value currency /> or <MoneyText value formatter />.
// Since: 2026-11-30.

const CURRENCY_INIT =
  /^\s*useCurrencyFormatter\(|new Intl\.NumberFormat\([\s\S]*(style:\s*["']currency["']|moneyFormatOptions\(|rateFormatOptions\(|INPUT_FORMAT\.(money|rate)\()/;
// Elements whose children must be text: a translated sentence keeps its
// placeholders, and <option> / SVG text cannot hold a <span>.
const TEXT_ONLY = new Set(["Trans", "option", "text", "tspan", "title"]);
const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration"
]);

/** The function a helper binding holds: `function f`, `const f = () => …`,
 *  or `const f = useCallback(() => …, deps)`. */
function helperFunction(definition) {
  const node = definition.node;
  if (node.type === "FunctionDeclaration") return node;
  if (node.type !== "VariableDeclarator" || !node.init) return null;
  const init = node.init;
  if (FUNCTIONS.has(init.type)) return init;
  if (
    init.type === "CallExpression" &&
    init.callee.type === "Identifier" &&
    init.callee.name === "useCallback" &&
    init.arguments[0] &&
    FUNCTIONS.has(init.arguments[0].type)
  )
    return init.arguments[0];
  return null;
}

/** What a function returns: its expression body, or its return statements
 *  (not those of functions nested in it). */
function returnedExpressions(fn) {
  if (fn.body.type !== "BlockStatement") return [fn.body];
  const out = [];
  const visit = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (node !== fn.body && FUNCTIONS.has(node.type)) return;
    if (node.type === "ReturnStatement") {
      if (node.argument) out.push(node.argument);
      return;
    }
    for (const key of Object.keys(node)) {
      if (key === "parent") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(fn.body);
  return out;
}

/** Each currency string `node` renders: through a choice, `||` / `??`, the
 *  right of `&&`, a `+` or an untagged template, parentheses and casts. */
function renderedCalls(node, isCurrencyString, out = []) {
  switch (node.type) {
    case "ConditionalExpression":
      renderedCalls(node.consequent, isCurrencyString, out);
      renderedCalls(node.alternate, isCurrencyString, out);
      break;
    case "LogicalExpression":
      if (node.operator !== "&&")
        renderedCalls(node.left, isCurrencyString, out);
      renderedCalls(node.right, isCurrencyString, out);
      break;
    case "BinaryExpression":
      if (node.operator === "+") {
        renderedCalls(node.left, isCurrencyString, out);
        renderedCalls(node.right, isCurrencyString, out);
      }
      break;
    case "TemplateLiteral":
      for (const expression of node.expressions)
        renderedCalls(expression, isCurrencyString, out);
      break;
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "ChainExpression":
      renderedCalls(node.expression, isCurrencyString, out);
      break;
    case "CallExpression":
      if (isCurrencyString(node)) out.push(node);
      break;
  }
  return out;
}

const noCurrencyStringInJsx = {
  meta: {
    type: "problem",
    docs: {
      description:
        "An on-screen amount renders with <Money>, not a currency formatter's string"
    }
  },
  create(context) {
    const source = context.sourceCode;
    // Names the file binds to a currency formatter, for one passed down as a prop.
    let fileFormatters = null;
    const fileFormatterNames = () => {
      if (fileFormatters) return fileFormatters;
      fileFormatters = new Set();
      const text = source.getText();
      for (const match of text.matchAll(
        /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(useCurrencyFormatter\(|new Intl\.NumberFormat\()/g
      )) {
        const start = match.index + match[0].length - match[2].length;
        const init = text.slice(start, text.indexOf(";", start) + 1 || undefined);
        if (CURRENCY_INIT.test(init)) fileFormatters.add(match[1]);
      }
      return fileFormatters;
    };

    const variableOf = (identifier) => {
      for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable) return variable;
      }
      return null;
    };

    const isCurrencyFormatter = (identifier) => {
      const definition = variableOf(identifier)?.defs[0];
      if (!definition) return false;
      if (definition.type === "Parameter")
        return fileFormatterNames().has(identifier.name);
      const node = definition.node;
      return (
        node.type === "VariableDeclarator" &&
        !!node.init &&
        CURRENCY_INIT.test(source.getText(node.init))
      );
    };

    const isFormatCall = (call) => {
      const callee = call.callee;
      if (callee.type === "Identifier") return callee.name === "formatMoney";
      return (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        callee.property.name === "format" &&
        callee.object.type === "Identifier" &&
        isCurrencyFormatter(callee.object)
      );
    };

    const helpers = new Map();
    const isHelperCall = (call) => {
      if (call.callee.type !== "Identifier") return false;
      const variable = variableOf(call.callee);
      if (!variable) return false;
      if (helpers.has(variable)) return helpers.get(variable);
      const fn = variable.defs[0] && helperFunction(variable.defs[0]);
      const returns =
        !!fn &&
        returnedExpressions(fn).some(
          (expression) => renderedCalls(expression, isFormatCall).length > 0
        );
      helpers.set(variable, returns);
      return returns;
    };

    const isCurrencyString = (call) => isFormatCall(call) || isHelperCall(call);

    const report = (rendered) => {
      for (const call of renderedCalls(rendered, isCurrencyString))
        context.report({
          node: call,
          message:
            "Render the amount with <Money value currency /> (or <MoneyText formatter /> for a formatter passed down): a formatted string cannot dim its decimals or show the true minus sign"
        });
    };

    const insideTextOnly = (node) => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (
          parent.type === "JSXElement" &&
          parent.openingElement.name.type === "JSXIdentifier" &&
          TEXT_ONLY.has(parent.openingElement.name.name)
        )
          return true;
      }
      return false;
    };

    /** A table column's `cell: (…) => …` arrow. */
    const isCellRenderer = (fn) =>
      fn?.type === "ArrowFunctionExpression" &&
      fn.parent?.type === "Property" &&
      fn.parent.value === fn &&
      fn.parent.key.type === "Identifier" &&
      fn.parent.key.name === "cell";

    return {
      JSXExpressionContainer(node) {
        const parent = node.parent;
        if (parent.type !== "JSXElement" && parent.type !== "JSXFragment")
          return;
        if (insideTextOnly(node)) return;
        report(node.expression);
      },
      ArrowFunctionExpression(node) {
        if (isCellRenderer(node) && node.body.type !== "BlockStatement")
          report(node.body);
      },
      ReturnStatement(node) {
        if (!node.argument) return;
        let fn = node.parent;
        while (fn && !FUNCTIONS.has(fn.type)) fn = fn.parent;
        if (isCellRenderer(fn)) report(node.argument);
      }
    };
  }
};

export default {
  meta: { name: "carbon" },
  rules: {
    "route-action-shape": routeActionShape,
    "no-currency-string-in-jsx": noCurrencyStringInJsx
  }
};
