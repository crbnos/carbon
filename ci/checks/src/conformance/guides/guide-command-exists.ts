// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuideCommands } from "../../sources/guides";

// A guide's commands are how an agent lists a module's rules from its tests.
// The tests moved from `e2e/database` to `tests/integration` and 75 commands
// kept saying `cd e2e`: the prose paths were updated, the commands were not,
// and nothing failed.
export const guideCommandExists = defineCheck({
  id: "guide-command-exists",
  description:
    "A `cd <folder> && …` command in an AGENTS.md, a .claude/rules file, a feature doc or a skill names a folder with tracked files, and each `vitest list|run` filter in it matches a tracked file there.",
  provenance: {
    deprecates:
      "a command in a guide that names a folder or test path that moved",
    replacedBy: "updating the command in the change that moves the folder",
    since: "2026-12-03",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "A guide tells the reader to run its commands; one that fails sends the reader back to guessing"
    }
  },
  reads: { commands: loadGuideCommands },
  rule() {
    return ({ commands }) =>
      commands.flatMap(({ file, line, folder, folderExists, unmatched }) => {
        const out: Violation[] = [];
        if (!folderExists) {
          out.push({
            file,
            line,
            snippet: `cd ${folder}`,
            message: `${folder} holds no tracked file, so this command fails: name the folder the files are in now.`
          });
          return out;
        }
        for (const filter of unmatched) {
          out.push({
            file,
            line,
            snippet: filter,
            message: `${filter} matches no tracked file under ${folder}, so vitest lists nothing: use a path or name that is there now.`
          });
        }
        return out;
      });
  }
});
