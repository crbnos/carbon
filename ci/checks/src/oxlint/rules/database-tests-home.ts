// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Node, type Rule, stringValue } from "../syntax.ts";

/**
 * CI has a database for one suite: tests/integration (the Database tests
 * workflow). A test elsewhere that skips itself without one is skipped on every
 * run anyone looks at, and rots unseen: when CI first ran that suite, 23 of its
 * tests failed on main. See `.claude/rules/testing.md` → Integration tests.
 */
export const databaseTestsHome: Rule = {
  create(context) {
    if (!/SUPABASE_DB_URL|hasLocalDatabase/.test(context.sourceCode.text))
      return {};
    const report = (node: Node) =>
      context.report({
        node,
        message:
          "CI has no database outside tests/integration, so this test never runs there. Move it there and use that folder's `test` (.claude/rules/testing.md → Integration tests)"
      });
    return {
      MemberExpression(node) {
        const name = memberName(node) ?? stringValue(node.property);
        if (name !== "SUPABASE_DB_URL") return;
        if (memberName(node.object) === "env") report(node);
      },
      Identifier(node) {
        const { name, parent } = node;
        if (name !== "hasLocalDatabase") return;
        // `import { a }` holds the name twice, at one place.
        if (parent.type === "ImportSpecifier" && parent.local !== node) return;
        report(node);
      }
    };
  }
};
