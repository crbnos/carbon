// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuides } from "../../sources/guides";

// A guide is a map: a path it names that is gone sends the next agent to read
// nothing, or to recreate the file. Only backticked repo paths count, and only
// literal ones: a glob, a placeholder (`{name}`, `<id>`, `$id`) or a command
// is not a file. A path is read from the repo root, then from the guide's own
// folder (a package guide names `scripts/x.sh`), and a file the root
// `.gitignore` names is one a build generates. `.ai/` itself may be named, a
// file in it may not: git ignores the folder, so nobody else has the file. A
// line that names a path because it must not exist carries
// `<!-- guide-path-exists: absent -->`.
export const guidePathExists = defineCheck({
  id: "guide-path-exists",
  description:
    "Every repo path an AGENTS.md, CLAUDE.md, .claude/rules file or feature doc names in backticks is a tracked file or a folder that holds one.",
  provenance: {
    deprecates: "a guide that names a file or folder that was moved or deleted",
    replacedBy: "updating the guide in the change that moves the file",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "An agent trusts the map: a dead path costs a search at best and a recreated file at worst"
    }
  },
  reads: { repo: loadGuides },
  rule() {
    const roots =
      /^(?:apps|packages|ci|e2e|scripts|docs|contrib|crates|\.ai|\.claude|\.github)\//;
    const notLiteral = /[*{}<>$…(\s]/;

    return ({ repo }) => {
      const paths = new Set([...repo.tracked, ...repo.generated]);
      for (const file of repo.tracked) {
        for (
          let at = file.indexOf("/");
          at !== -1;
          at = file.indexOf("/", at + 1)
        ) {
          paths.add(file.slice(0, at));
        }
      }

      const out: Violation[] = [];
      for (const { file, contents } of repo.guides) {
        const folder = file.slice(0, file.lastIndexOf("/") + 1);
        contents.split("\n").forEach((text, index) => {
          if (text.includes("<!-- guide-path-exists: absent -->")) return;
          for (const [, token = ""] of text.matchAll(/`([^`\n]+)`/g)) {
            if (!roots.test(token) || notLiteral.test(token)) continue;
            const path = token.replace(/\/+$/, "");
            if (paths.has(path) || paths.has(folder + path)) continue;
            out.push({
              file,
              line: index + 1,
              snippet: token,
              message: `${token} is not a tracked file or folder: point the guide at where it lives now, or delete the mention.`
            });
          }
        });
      }
      return out;
    };
  }
});
