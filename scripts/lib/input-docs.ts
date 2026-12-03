// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  type CallExpression,
  isCallExpression,
  isIdentifier,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isStringLiteral,
  isVariableDeclaration,
  type Node,
  NodeFlags
} from "typescript/ast";
import type { Program } from "typescript/sync";
import { definitionOf, descendantsOf, propertyOf, valueOf } from "./program";

/** The `input:` expression of a `defineServiceFn({ … })` call. */
function inputOf(call: CallExpression): Node | undefined {
  const definition = call.arguments[0];
  return definition && isObjectLiteralExpression(definition)
    ? valueOf(definition, "input")
    : undefined;
}

/**
 * The validator a schema expression is built from: `x` in
 * `x.extend({ … }).required(…)`, as its declared value.
 */
function baseValidator(program: Program, expression: Node): Node | undefined {
  let node: Node = expression;
  while (isCallExpression(node) || isPropertyAccessExpression(node)) {
    node = node.expression;
  }
  if (!isIdentifier(node) || node.text === "z") return undefined;
  const definition = definitionOf(program, node);
  if (
    !definition ||
    !isVariableDeclaration(definition) ||
    definition.getSourceFile().fileName.includes("/node_modules/")
  ) {
    return undefined;
  }
  return definition.initializer;
}

function literalText(node: Node | undefined): string | undefined {
  return node && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

/**
 * The text of a `.describe(…)` argument: a string literal, or a `const`
 * declared as one, in the same file or imported.
 */
function describeArgumentText(
  program: Program,
  argument: Node | undefined
): string | undefined {
  if (!argument || !isIdentifier(argument)) return literalText(argument);
  const definition = definitionOf(program, argument);
  return definition &&
    isVariableDeclaration(definition) &&
    definition.parent.flags & NodeFlags.Const
    ? literalText(definition.initializer)
    : undefined;
}

/**
 * The text of a `.describe(…)` on a field's own schema: its method chain
 * (`z.string().min(1).describe("…").optional()`), never a call inside an
 * argument, so a nested field's description stays on the nested field.
 */
function describeText(
  program: Program,
  initializer: Node
): string | undefined {
  let node = initializer;
  while (isCallExpression(node)) {
    const callee: Node = node.expression;
    if (!isPropertyAccessExpression(callee)) return undefined;
    if (callee.name.text === "describe") {
      return describeArgumentText(program, node.arguments[0]);
    }
    node = callee.expression;
  }
  return undefined;
}

/**
 * The `.describe("…")` text of each top-level field of a service function's
 * zod input. The published schema is built from the input's TYPE, which
 * carries no descriptions, so they are read from the source: the object
 * literals the input expression passes to `z.object` / `.extend` and the
 * validator it extends, never a nested object's fields.
 */
export function inputFieldDescriptions(
  program: Program,
  call: CallExpression
): Map<string, string> {
  const out = new Map<string, string>();
  let expression = inputOf(call);
  for (let depth = 0; expression && depth < 3; depth++) {
    const calls = descendantsOf(expression, isCallExpression);
    if (isCallExpression(expression)) calls.unshift(expression);
    const fieldLists = calls
      .filter(({ expression: callee }) => {
        const name = isPropertyAccessExpression(callee) ? callee.name.text : "";
        return [
          "object",
          "looseObject",
          "strictObject",
          "extend",
          "safeExtend"
        ].includes(name);
      })
      .map((candidate) => candidate.arguments[0])
      .filter((argument) => argument !== undefined)
      .filter(isObjectLiteralExpression);
    // Only the outermost object literals: a field's own object is nested.
    const outermost = fieldLists.filter(
      (list) => !fieldLists.some((other) => other !== list && list.pos > other.pos && list.end <= other.end)
    );
    for (const list of outermost) {
      for (const property of list.properties) {
        if (!isPropertyAssignment(property)) continue;
        const name = property.name.getText().replace(/^["']|["']$/g, "");
        const text = describeText(program, property.initializer);
        if (text && !out.has(name)) out.set(name, text);
      }
    }
    expression = baseValidator(program, expression);
  }
  return out;
}

const genericFilterCache = new Map<string, Set<string>>();

/** The functions of a service file that call `setGenericQueryFilters`. */
function genericFilterFunctions(serviceFile: string): Set<string> {
  let names = genericFilterCache.get(serviceFile);
  if (names) return names;
  names = new Set();
  let text = "";
  try {
    text = readFileSync(serviceFile, "utf8");
  } catch {
    genericFilterCache.set(serviceFile, names);
    return names;
  }
  const starts = [...text.matchAll(/^export (?:async )?function (\w+)\(/gm)];
  starts.forEach((match, index) => {
    const end = starts[index + 1]?.index ?? text.length;
    if (text.slice(match.index, end).includes("setGenericQueryFilters(")) {
      names.add(match[1]!);
    }
  });
  genericFilterCache.set(serviceFile, names);
  return names;
}

/**
 * Whether a service function's `run` calls a building block of its module's
 * `.service.ts` that applies the generic list filters.
 */
export function appliesGenericFilters(call: CallExpression): boolean {
  const serverFile = call.getSourceFile().fileName;
  const serviceFile = path.join(
    path.dirname(serverFile),
    path.basename(serverFile).replace(/\.server\.ts$/, ".service.ts")
  );
  const filtered = genericFilterFunctions(serviceFile);
  if (filtered.size === 0) return false;
  const definition = call.arguments[0];
  const run =
    definition && isObjectLiteralExpression(definition)
      ? propertyOf(definition, "run")
      : undefined;
  const text = run?.getText() ?? "";
  return [...text.matchAll(/\bservice\.(\w+)\(/g)].some((match) =>
    filtered.has(match[1]!)
  );
}
