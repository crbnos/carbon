// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadGuides } from "../../sources/guides";

// Claude Code reads CLAUDE.md, not AGENTS.md. A folder's guide reaches it only
// through a CLAUDE.md beside it that imports the guide. The root CLAUDE.md is
// loaded on its own and may say more.
export const agentsMdLoads = defineCheck({
  id: "agents-md-loads",
  description:
    "Every AGENTS.md below the repo root has a CLAUDE.md beside it whose content is @AGENTS.md.",
  provenance: {
    deprecates: "an AGENTS.md with no CLAUDE.md beside it",
    replacedBy: "a CLAUDE.md that holds only @AGENTS.md",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "Claude Code never loads an AGENTS.md on its own, so a guide without its CLAUDE.md is written for nobody"
    }
  },
  reads: { repo: loadGuides },
  rule() {
    return ({ repo }) => {
      const contentsOf = new Map(
        repo.guides.map(({ file, contents }) => [file, contents])
      );
      const out: Violation[] = [];
      for (const { file } of repo.guides) {
        if (file === "AGENTS.md" || !file.endsWith("/AGENTS.md")) continue;
        const claude = file.replace(/AGENTS\.md$/, "CLAUDE.md");
        const contents = contentsOf.get(claude);
        if (contents?.trim() === "@AGENTS.md") continue;
        out.push({
          file: contents === undefined ? file : claude,
          line: contents === undefined ? 0 : 1,
          snippet: claude,
          message: `Claude Code never loads ${file}: make ${claude} hold the single line @AGENTS.md.`
        });
      }
      return out;
    };
  }
});
