// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { typescript } from "../../sources/inputs";
import { lineOf } from "../../sources/text";

// Test ids live in one list, `TestRegistry` in packages/testing/src/registry.ts,
// that the app and the end-to-end tests both import. An id typed as a string at
// the element is not in that list: no test can name it without retyping it,
// and renaming it breaks a test at run time, not at typecheck.
export const noLiteralTestId = defineCheck({
  files: typescript,
  id: "no-literal-test-id",
  description:
    "A data-testid comes from the test id list (@carbon/testing), never a string",
  provenance: {
    deprecates: 'data-testid="some-id" typed at the element',
    replacedBy:
      'data-testid={getTestId("action", "<record>.<verb>")}, or data-testid={getTestId("field", name)} on a form field\'s group (@carbon/testing)',
    since: "2026-11-24",
    guards: {
      rule: ".claude/rules/conventions-ui.md",
      reason:
        "The test id list is what the app and the end-to-end suite share; an id typed as a string compiles, then breaks the suite at run time in another repository"
    }
  },
  rule() {
    // Anything but `getTestId(…)`, or the id a shared component was given.
    const literalTestId = /data-testid=(?!\{\s*(?:getTestId\(|testId\s*\}))/g;

    return (file, contents) => {
      if (!file.endsWith(".tsx")) return [];
      const lines = contents.split("\n");
      return [...contents.matchAll(literalTestId)].map((match) => {
        const line = lineOf(contents, match.index);
        return {
          file,
          line,
          snippet: lines[line - 1]?.trim() ?? "",
          message:
            'Add the name to `TestRegistry` in packages/testing/src/registry.ts and pass `data-testid={getTestId("action", "…")}`. See .claude/rules/conventions-ui.md, Test ids.'
        };
      });
    };
  }
});
