// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { isFeatureDoc, loadGuides } from "../../sources/guides";

// Every guide and rule is read into an agent's context whole, each time it
// loads. A guide is a map; detail that grows it belongs next to the code.
export const guideSizeBudget = defineCheck({
  id: "guide-size-budget",
  description:
    "The root AGENTS.md is at most 10,000 bytes, any other AGENTS.md 8,000, and a .claude/rules file or a feature doc (<folder>/docs/<name>.md) 12,000.",
  provenance: {
    deprecates: "a guide or rule that grows into a manual",
    replacedBy: "a short map, with detail in doc comments and tests",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "Each byte of a guide is spent in every session that loads it, and a long guide drifts from the code faster"
    }
  },
  reads: { repo: loadGuides },
  rule() {
    const limitOf = (file: string): number | undefined => {
      if (file === "AGENTS.md") return 10_000;
      if (file.endsWith("/AGENTS.md")) return 8_000;
      if (file.startsWith(".claude/rules/") || isFeatureDoc(file)) {
        return 12_000;
      }
      return undefined;
    };

    return ({ repo }) => {
      const out: Violation[] = [];
      for (const { file, contents } of repo.guides) {
        const limit = limitOf(file);
        const bytes = Buffer.byteLength(contents, "utf8");
        if (limit === undefined || bytes <= limit) continue;
        out.push({
          file,
          line: 0,
          snippet: `${bytes} bytes`,
          message: `${file} is ${bytes} bytes, over its limit of ${limit}: move detail into a doc comment or a test, or cut it.`
        });
      }
      return out;
    };
  }
});
