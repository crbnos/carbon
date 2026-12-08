// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadRuleGlobs } from "../../sources/guides";

// Claude Code loads a rule when a file its `paths:` matches is in play. A glob
// that matches nothing, after a folder moved, silently stops the rule loading.
// A brace group followed by `+` (`x+/{a,b}+/**`) reads as a quantified group
// to the glob matcher and matches nothing, so each folder gets its own line.
export const ruleGlobMatches = defineCheck({
  id: "rule-glob-matches",
  description:
    "Every glob in a .claude/rules file's paths: frontmatter matches at least one tracked file.",
  provenance: {
    deprecates: "a rule whose paths: glob names a folder that moved",
    replacedBy: "updating the glob in the change that moves the folder",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "A rule whose globs match nothing never loads, so the agent works without it and nothing says so"
    }
  },
  reads: { globs: loadRuleGlobs },
  rule() {
    return ({ globs }) =>
      globs
        .filter(({ matched }) => matched === 0)
        .map(({ file, line, glob }): Violation => ({
          file,
          line,
          snippet: glob,
          message: /\}\+/.test(glob)
            ? `${glob} matches no tracked file, because a {a,b} group before + is read as a repeated group: write one line per folder, e.g. x+/a+/** and x+/b+/**.`
            : `${glob} matches no tracked file, so the rule never loads for it: point the glob at where those files live now, or delete it.`
        }));
  }
});
