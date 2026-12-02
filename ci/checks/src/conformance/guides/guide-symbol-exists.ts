// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuideNames } from "../../sources/guides";

// A guide is a map: it names the function to start reading at. After a rename
// the name still reads as true, and an agent spends its first turns searching
// for a function that is gone.
export const guideSymbolExists = defineCheck({
  id: "guide-symbol-exists",
  description:
    "A camelCase code name in backticks in an AGENTS.md, a .claude/rules file or a feature doc appears in a tracked source file.",
  provenance: {
    deprecates:
      "a guide that names a function, column or key that was renamed or removed",
    replacedBy: "updating the guide in the change that renames it",
    since: "2026-12-02",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "A guide points at code by name; a dead name sends the reader looking for something that is not there"
    }
  },
  reads: { names: loadGuideNames },
  rule() {
    return ({ names }) =>
      names.mentions
        .filter(({ name }) => !names.found.has(name))
        .map(({ file, line, name }): Violation => ({
          file,
          line,
          snippet: name,
          message: `${name} is in no tracked source file: write the name the code uses now, or delete the line. For an invented example, do not put it in backticks.`
        }));
  }
});
