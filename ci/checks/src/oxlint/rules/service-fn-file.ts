// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, isFunction, type Node, type Rule } from "../syntax.ts";

/** The `permission: {}` of a service function's definition. */
function emptyPermission(call: Node): Node | undefined {
  if (call.type !== "CallExpression") return;
  const [definition] = call.arguments;
  if (definition?.type !== "ObjectExpression") return;
  for (const property of definition.properties)
    if (
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === "permission" &&
      property.value.type === "ObjectExpression" &&
      property.value.properties.length === 0
    )
      return property;
}

/**
 * A module's `<module>.server.ts` (or `<module>.ee.server.ts`) is its API: every
 * export is a `defineServiceFn` const, published as `<module>_<name>` and
 * called by routes as `api.<module>.<name>(input)`. Anything else — a helper
 * function, a class, an exported constant — is a building block and lives in
 * `<module>.service.ts`. Types and plain (non-function) constants may stay.
 */
export const serviceFnFile: Rule = {
  create(context) {
    const { sourceCode } = context;
    const report = (node: Node, why: string) =>
      context.report({
        node,
        message: `${why} Move it to the module's .service.ts; its .server.ts holds only service functions.`
      });
    return {
      Program(program) {
        for (const statement of program.body) {
          const exported = statement.type === "ExportNamedDeclaration";
          const node = (exported && statement.declaration) || statement;
          switch (node.type) {
            case "ImportDeclaration":
            case "TSTypeAliasDeclaration":
            case "TSInterfaceDeclaration":
              continue;
            case "VariableDeclaration":
              break;
            default:
              report(
                "id" in node && node.id ? node.id : statement,
                "Not a service function."
              );
              continue;
          }
          for (const { id, init } of node.declarations) {
            const name = sourceCode.getText(id);
            if (
              init?.type === "CallExpression" &&
              calleeName(init) === "defineServiceFn"
            ) {
              if (!exported)
                report(id, `${name}: a service function nothing can call.`);
              const permission = emptyPermission(init);
              if (permission)
                context.report({
                  node: permission,
                  message: `${name}: permission {} reads as "nothing required". Write "employee" for any employee of the company.`
                });
            } else if (init && isFunction(init)) {
              report(id, `${name}: a function, not a service function.`);
            } else if (exported) {
              report(id, `${name}: an export that is not a service function.`);
            }
          }
        }
      }
    };
  }
};
