// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  calleeName,
  contains,
  type Context,
  type Node,
  type NodeOf,
  type Rule
} from "../syntax.ts";

/** What the route file exports as `name`. */
const exportOf = (program: NodeOf<"Program">, name: string) =>
  program.body.find((statement) => {
    if (statement.type !== "ExportNamedDeclaration") return false;
    const { declaration } = statement;
    if (declaration?.type === "FunctionDeclaration")
      return declaration.id?.name === name;
    return (
      declaration?.type === "VariableDeclaration" &&
      declaration.declarations.some(
        ({ id }) => id.type === "Identifier" && id.name === name
      )
    );
  });

const rendersPage = (program: NodeOf<"Program">) =>
  program.body.some(
    (statement) =>
      statement.type === "ExportDefaultDeclaration" ||
      (statement.type === "ExportNamedDeclaration" &&
        statement.specifiers.some(
          ({ exported }) =>
            exported.type === "Identifier" && exported.name === "default"
        ))
  );

const calls = (context: Context, node: Node, name: string) =>
  contains(
    context,
    node,
    (inner) => inner.type === "CallExpression" && calleeName(inner) === name
  );

/**
 * An index route that renders nothing exists to redirect (`/x/issue/:id` →
 * `…/details`). React Router runs the loaders of a matched branch in parallel,
 * so its parents' loaders ran in full for a request that was about to be
 * redirected: one hover prefetch of a bare issue link cost ~20 queries, thrown
 * away, and a click cost them twice. Exporting the redirect as middleware runs
 * it before any loader. A route with a default export renders a page, and one
 * without a redirect is a resource route; neither is reported.
 */
export const indexRedirectBeforeLoaders: Rule = {
  create(context) {
    return {
      Program(program) {
        const loader = exportOf(program, "loader");
        if (!loader || rendersPage(program)) return;
        if (!calls(context, program, "redirect")) return;
        const middleware = exportOf(program, "middleware");
        if (middleware && calls(context, middleware, "redirectBeforeLoaders"))
          return;
        context.report({
          node: loader,
          message:
            "Add `export const middleware = [redirectBeforeLoaders(loader)];` (@carbon/utils/redirect) so the redirect runs before the parents' loaders"
        });
      }
    };
  }
};
