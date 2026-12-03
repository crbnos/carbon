// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { isContractDoc, isFeatureDoc, loadGuides } from "../../sources/guides";

/**
 * The most bytes one file may hold: root guide, other guide, rule or feature
 * doc. These are about how much an agent reads at once, so they do not grow
 * with the repo. Raise one only for that reason (a model that keeps more in
 * view), and say what you measured in the commit.
 */
export const GUIDE_LIMITS = { root: 10_000, guide: 8_000, rule: 12_000 };

/**
 * The most bytes of feature docs one AGENTS.md may own (the docs whose
 * nearest guide it is): four full docs. A repo that grows adds folders, each
 * with its own guide and its own budget, so the total has no fixed ceiling.
 */
export const FEATURE_DOCS_PER_GUIDE_LIMIT = 48_000;

// Every guide and rule is read into an agent's context whole, each time it
// loads. A guide is a map; detail that grows it belongs next to the code.
export const guideSizeBudget = defineCheck({
  id: "guide-size-budget",
  description:
    "The root AGENTS.md is at most 10,000 bytes, any other AGENTS.md 8,000, and a .claude/rules file or a feature doc (<folder>/docs/<name>.md) 12,000, as is BACKWARD_COMPATIBILITY.md. The feature docs nearest one AGENTS.md are together at most 48,000.",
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
      if (file === "AGENTS.md") return GUIDE_LIMITS.root;
      if (file.endsWith("/AGENTS.md")) return GUIDE_LIMITS.guide;
      if (
        file.startsWith(".claude/rules/") ||
        isFeatureDoc(file) ||
        isContractDoc(file)
      ) {
        return GUIDE_LIMITS.rule;
      }
      return undefined;
    };

    return ({ repo }) => {
      const out: Violation[] = [];
      const guideFolders = repo.guides
        .filter(({ file }) => /(?:^|\/)AGENTS\.md$/.test(file))
        .map(({ file }) => file.slice(0, -"AGENTS.md".length));
      const ownerOf = (file: string) =>
        guideFolders
          .filter((folder) => file.startsWith(folder))
          .sort((a, b) => b.length - a.length)[0] ?? "";
      const owned = new Map<string, number>();
      for (const { file, contents } of repo.guides) {
        const limit = limitOf(file);
        const bytes = Buffer.byteLength(contents, "utf8");
        if (isFeatureDoc(file)) {
          const owner = ownerOf(file);
          owned.set(owner, (owned.get(owner) ?? 0) + bytes);
        }
        if (limit === undefined || bytes <= limit) continue;
        out.push({
          file,
          line: 0,
          snippet: `${bytes} bytes`,
          message: `${file} is ${bytes} bytes, over its limit of ${limit}: move detail into a doc comment or a test, or cut it.`
        });
      }
      for (const [owner, bytes] of owned) {
        if (bytes <= FEATURE_DOCS_PER_GUIDE_LIMIT) continue;
        out.push({
          file: `${owner}AGENTS.md`,
          line: 0,
          snippet: `${bytes} bytes of feature docs`,
          message: `${owner}AGENTS.md owns ${bytes} bytes of feature docs, over the limit of ${FEATURE_DOCS_PER_GUIDE_LIMIT}: give one feature its own folder with an AGENTS.md, or move detail into doc comments and tests.`
        });
      }
      return out;
    };
  }
});
