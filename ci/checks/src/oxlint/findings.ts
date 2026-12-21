// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RuleTester } from "oxlint/plugins-dev";
import type { Node, Rule } from "./syntax.ts";

// Run each case where it is written, not as a vitest test of its own.
RuleTester.describe = (_, run) => run();
RuleTester.it = (_, run) => run();

type Finding = { line: number; snippet: string; message: string };

/**
 * What `rule` reports in `code`, read as the repo's `file`: each finding with
 * the source text it points at. For tests: `RuleTester` parses the code and
 * runs the rule as oxlint does, and throws when the code does not parse.
 */
export function findings(
  rule: Rule,
  code: string,
  file = "apps/erp/app/components/Example.tsx"
): Finding[] {
  const found: Finding[] = [];
  const recording: Rule = {
    create: (context) =>
      rule.create(
        Object.create(context, {
          report: {
            value: ({ node, message = "" }: { node: Node; message?: string }) =>
              found.push({
                line: node.loc.start.line,
                snippet: context.sourceCode.getText(node),
                message
              })
          }
        })
      )
  };
  new RuleTester({ cwd: "/repo" }).run("rule", recording, {
    valid: [{ code, filename: file }],
    invalid: []
  });
  return found.sort((a, b) => a.line - b.line);
}

/** The source text of each finding: `findings` for a test that needs no more. */
export const snippets = (rule: Rule, code: string, file?: string): string[] =>
  findings(rule, code, file).map((finding) => finding.snippet);
