// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RuleTester } from "oxlint/plugins-dev";

// oxlint loads this folder through Node, so it imports nothing at run time but
// its own files, by their full name.

/** A rule of the `carbon` oxlint plugin. */
export type Rule = Extract<
  Parameters<RuleTester["run"]>[1],
  { create: unknown }
>;
export type Context = Parameters<Rule["create"]>[0];
type Visitor = ReturnType<Rule["create"]>;

/** The node a visitor gets: `NodeOf<"CallExpression">`. */
export type NodeOf<Type extends keyof Visitor> = Parameters<
  NonNullable<Visitor[Type]>
>[0];
export type Node = NodeOf<"CallExpression">["parent"];

/** `name` in `x.name` and `x?.name`, or undefined for anything else (`x[name]` included). */
export function memberName(node: Node): string | undefined {
  return node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier"
    ? node.property.name
    : undefined;
}

/** The last name of what a call calls: `send` in `send()`, `mail.send()` and `new Send()`. */
export function calleeName(
  node: NodeOf<"CallExpression"> | NodeOf<"NewExpression">
): string | undefined {
  return node.callee.type === "Identifier"
    ? node.callee.name
    : memberName(node.callee);
}

/** The text of a string, or of a template with no `${}`. */
export function stringValue(node: Node | null | undefined): string | undefined {
  if (node?.type === "Literal")
    return typeof node.value === "string" ? node.value : undefined;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.raw;
}

type FunctionNode =
  | NodeOf<"ArrowFunctionExpression">
  | NodeOf<"FunctionExpression">
  | NodeOf<"FunctionDeclaration">;

export function isFunction(node: Node): node is FunctionNode {
  return (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  );
}

/** The direct child nodes of `node`, in source order. */
function childrenOf({ sourceCode }: Context, node: Node): Node[] {
  return (sourceCode.visitorKeys[node.type] ?? []).flatMap((key) => {
    const child: Node | null | (Node | null)[] = Reflect.get(node, key);
    // A hole in a list (`[a, , b]`) is null.
    return (Array.isArray(child) ? child : [child]).filter((item) => !!item);
  });
}

/** Whether `test` is true for `node` or a node inside it. */
export function contains(
  context: Context,
  node: Node,
  test: (node: Node) => boolean
): boolean {
  return (
    test(node) ||
    childrenOf(context, node).some((child) => contains(context, child, test))
  );
}

/** What a function returns: its expression body, or its `return`s, not those of functions nested in it. */
export function returnsOf(context: Context, fn: FunctionNode): Node[] {
  if (!fn.body) return [];
  if (fn.body.type !== "BlockStatement") return [fn.body];
  const returned: Node[] = [];
  const visit = (node: Node) => {
    if (isFunction(node)) return;
    if (node.type === "ReturnStatement" && node.argument)
      returned.push(node.argument);
    childrenOf(context, node).forEach(visit);
  };
  visit(fn.body);
  return returned;
}

/** The variable `name` is where `node` uses it. */
export function variableOf({ sourceCode }: Context, node: Node, name: string) {
  let scope: ReturnType<typeof sourceCode.getScope> | null =
    sourceCode.getScope(node);
  for (; scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable;
  }
}

/** The nodes around `node`, the closest first. */
export function* ancestors(node: Node): Generator<Node> {
  for (let at: Node | null = node.parent; at; at = at.parent) yield at;
}
