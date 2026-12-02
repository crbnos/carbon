// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuides, loadLocalClaudeMd } from "../../sources/guides";

// Claude Code (since 2.1.277) reads an AGENTS.md on its own, at the root and
// in a folder when it reads a file there, but only while no CLAUDE.md is in
// the working directory or above it. One CLAUDE.md turns that off for every
// AGENTS.md at or below its folder; at the repo root, for all of them. So the
// repo keeps none, and each guide's content lives in its AGENTS.md.
//
// The check looks at the disk as well as at tracked files. A pull deletes a
// tracked CLAUDE.md, but a developer's own CLAUDE.local.md, or a
// .claude/CLAUDE.md that .gitignore hides, stays and keeps turning the guides
// off for that developer alone. The pre-commit hook runs this check, so it
// fails there and says why.
export const noClaudeMd = defineCheck({
  id: "no-claude-md",
  description:
    "No file on disk, tracked or not, is named CLAUDE.md or CLAUDE.local.md (or sits at .claude/CLAUDE.md), at any depth: every guide is an AGENTS.md.",
  provenance: {
    deprecates: "a CLAUDE.md beside or above an AGENTS.md",
    replacedBy: "the AGENTS.md alone, which Claude Code reads on its own",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "One CLAUDE.md stops Claude Code reading every AGENTS.md at or below its folder, so those guides are written for nobody"
    }
  },
  reads: { repo: loadGuides, local: loadLocalClaudeMd },
  rule() {
    return ({ repo, local }) => {
      const tracked = repo.guides
        .map(({ file }) => file)
        .filter((file) => /(?:^|\/)CLAUDE\.md$/.test(file));
      const isTracked = new Set(repo.tracked.concat(tracked));
      return [...new Set(tracked.concat(local))].map((file): Violation => {
        const folder = file.replace(
          /(?:^|\/)(?:\.claude\/)?CLAUDE(?:\.local)?\.md$/,
          ""
        );
        const agents = folder ? `${folder}/AGENTS.md` : "AGENTS.md";
        const where = folder || "the repo root (all of them)";
        return {
          file,
          line: 0,
          snippet: file,
          message: isTracked.has(file)
            ? `Delete ${file} and put its content in ${agents}: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below ${where}.`
            : `Delete your local ${file} (git does not track it, so no pull removes it): it stops Claude Code reading every AGENTS.md at or below ${where}. Put what it says in ${agents}, or in ~/.claude/CLAUDE.md if it is only for you.`
        };
      });
    };
  }
});
