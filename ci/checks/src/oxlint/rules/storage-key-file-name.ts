// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  calleeName,
  type Context,
  isFunction,
  memberName,
  type Node,
  returnsOf,
  type Rule,
  variableOf
} from "../syntax.ts";

/** The argument of each storage write that is the key it writes. */
const keyArgument = new Map([
  ["upload", 0],
  ["uploadToSignedUrl", 0],
  ["createSignedUploadUrl", 0],
  ["move", 1],
  ["copy", 1]
]);

/** String methods whose result still holds the characters storage refuses. */
const keepsCharacters = new Set([
  "trim",
  "trimStart",
  "trimEnd",
  "toLowerCase",
  "toUpperCase",
  "normalize"
]);

const maxHops = 4;

/** What `name` holds where `use` reads it: an initializer, or a function. */
const valuesOf = (context: Context, use: Node, name: string): Node[] =>
  (variableOf(context, use, name)?.defs ?? []).flatMap((definition) => {
    const node = definition.node as Node;
    if (node.type === "FunctionDeclaration") return [node];
    return node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.init
      ? [node.init]
      : [];
  });

/**
 * Supabase Storage refuses a key holding any character outside a short ASCII
 * list ("Invalid key"), so a picked file named "Induction — Staff.pdf" or
 * "Révision.pdf" fails to upload when its name goes into the key as it is.
 * `?`, `#` and `%` in a name change which key the URL names, and `/` makes a
 * folder. See `packages/files/AGENTS.md`.
 *
 * The rule follows the key a storage write is given through the file's own
 * variables, path helpers, template literals and `+` to a raw `x.name`, through
 * `.trim()`, a case change or `.normalize()`. Any other call ends the trail:
 * `${safeStorageFileName(file.name)}` passes, and so does an extension read
 * with `file.name.split(".")`.
 */
export const storageKeyFileName: Rule = {
  create(context) {
    if (!context.sourceCode.text.includes(".name")) return {};
    // Two writes may share one key.
    const reported = new Set<Node>();

    /** Each raw `x.name` the key expression is built from. */
    const rawNames = (node: Node, hops: number, seen: Set<Node>): Node[] => {
      if (seen.has(node) || hops > maxHops) return [];
      seen.add(node);
      const all = (nodes: Node[], hop = hops) =>
        nodes.flatMap((part) => rawNames(part, hop, seen));
      switch (node.type) {
        case "MemberExpression":
          return memberName(node) === "name" ? [node] : [];
        case "TemplateLiteral":
          return all(node.expressions);
        case "ChainExpression":
        case "TSAsExpression":
        case "TSNonNullExpression":
          return all([node.expression]);
        case "ConditionalExpression":
          return all([node.consequent, node.alternate]);
        case "LogicalExpression":
        case "BinaryExpression":
          return all([node.left, node.right]);
        case "Identifier":
          return all(valuesOf(context, node, node.name), hops + 1);
        case "CallExpression": {
          const { callee } = node;
          if (callee.type === "MemberExpression")
            return keepsCharacters.has(calleeName(node) ?? "")
              ? all([callee.object])
              : [];
          return callee.type === "Identifier"
            ? all(
                valuesOf(context, node, callee.name)
                  .filter(isFunction)
                  .flatMap((fn) => returnsOf(context, fn)),
                hops + 1
              )
            : [];
        }
        default:
          return [];
      }
    };

    return {
      CallExpression(node) {
        const key =
          node.arguments[keyArgument.get(memberName(node.callee) ?? "") ?? -1];
        for (const name of key ? rawNames(key, 0, new Set()) : []) {
          if (reported.has(name)) continue;
          reported.add(name);
          context.report({
            node: name,
            message:
              "A storage key holds this name as it is: storage refuses a key with any character outside its ASCII list (Invalid key), and `?`, `#`, `%` or `/` change which key it names. Pass it through safeStorageFileName (@carbon/files) or stripSpecialCharacters (@carbon/utils/string)."
          });
        }
      }
    };
  }
};
