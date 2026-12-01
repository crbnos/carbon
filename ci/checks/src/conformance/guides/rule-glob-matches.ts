// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { matchesGlob } from "node:path";
import { defineCheck, type Violation } from "../../check";
import { loadGuides } from "../../sources/guides";

// Claude Code loads a rule when a file its `paths:` matches is in play. A glob
// that matches nothing, after a folder moved, silently stops the rule loading.
// Both YAML list forms are read: a block list and an inline `[...]` list.
// `path.matchesGlob` agrees with Claude Code on `x+/{a,b}+/**`: a `+` after a
// brace is literal, not an extglob.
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
  reads: { repo: loadGuides },
  rule() {
    const unquote = (value: string) =>
      value.trim().replace(/^(["'])(.*)\1$/, "$2");

    /** Each glob of the frontmatter's `paths:`, with its 1-based line. */
    function globsOf(contents: string): { glob: string; line: number }[] {
      const lines = contents.split("\n");
      if (lines[0]?.trim() !== "---") return [];
      const out: { glob: string; line: number }[] = [];
      for (let i = 1; i < lines.length && lines[i]?.trim() !== "---"; i++) {
        const paths = /^paths:\s*(.*)$/.exec(lines[i] ?? "");
        if (!paths) continue;
        const inline = /^\[(.*)\]\s*$/.exec(paths[1] ?? "");
        if (inline) {
          for (const item of (inline[1] ?? "").split(",")) {
            if (item.trim()) out.push({ glob: unquote(item), line: i + 1 });
          }
          continue;
        }
        for (let j = i + 1; j < lines.length; j++) {
          const item = /^\s*-\s+(.+)$/.exec(lines[j] ?? "");
          if (!item) break;
          out.push({ glob: unquote(item[1] ?? ""), line: j + 1 });
        }
      }
      return out;
    }

    return ({ repo }) => {
      const out: Violation[] = [];
      for (const { file, contents } of repo.guides) {
        if (!file.startsWith(".claude/rules/")) continue;
        for (const { glob, line } of globsOf(contents)) {
          // Only files under the glob's literal folder can match it.
          const literal = glob.slice(0, glob.search(/[*?[{]|$/));
          const folder = literal.slice(0, literal.lastIndexOf("/") + 1);
          const matches = repo.tracked.some(
            (path) => path.startsWith(folder) && matchesGlob(path, glob)
          );
          if (matches) continue;
          out.push({
            file,
            line,
            snippet: glob,
            message: `${glob} matches no tracked file, so the rule never loads for it: point the glob at where those files live now, or delete it.`
          });
        }
      }
      return out;
    };
  }
});
