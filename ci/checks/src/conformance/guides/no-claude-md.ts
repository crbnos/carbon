// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuides } from "../../sources/guides";

// Claude Code (since 2.1.277) reads an AGENTS.md on its own, at the root and
// in a folder when it reads a file there, but only while no CLAUDE.md is in
// the working directory or above it. One CLAUDE.md turns that off for every
// AGENTS.md at or below its folder; at the repo root, for all of them. So the
// repo keeps none, and each guide's content lives in its AGENTS.md.
export const noClaudeMd = defineCheck({
  id: "no-claude-md",
  description:
    "No tracked file is named CLAUDE.md (or .claude/CLAUDE.md), at any depth: every guide is an AGENTS.md.",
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
  reads: { repo: loadGuides },
  rule() {
    return ({ repo }) =>
      repo.guides
        .filter(({ file }) => /(?:^|\/)CLAUDE\.md$/.test(file))
        .map(({ file }): Violation => {
          const folder = file.replace(/(?:^|\/)(?:\.claude\/)?CLAUDE\.md$/, "");
          const agents = folder ? `${folder}/AGENTS.md` : "AGENTS.md";
          return {
            file,
            line: 0,
            snippet: file,
            message: `Delete ${file} and put its content in ${agents}: one CLAUDE.md stops Claude Code reading every AGENTS.md at or below ${folder || "the repo root (all of them)"}.`
          };
        });
  }
});
