// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { isFeatureDoc, loadGuides } from "../../sources/guides";

/**
 * The most bytes all guides, rules and feature docs may hold together. Set
 * just above the total on the day it was added (787 KB), so the whole body
 * of prose cannot grow back one file at a time. When it fires, turn a rule
 * into a check or a test title, or cut what a doc comment already says.
 */
export const GUIDE_TOTAL_LIMIT = 820_000;

/** The most bytes one file may hold: root guide, other guide, rule or feature doc. */
export const GUIDE_LIMITS = { root: 10_000, guide: 8_000, rule: 12_000 };

// Every guide and rule is read into an agent's context whole, each time it
// loads. A guide is a map; detail that grows it belongs next to the code.
export const guideSizeBudget = defineCheck({
  id: "guide-size-budget",
  description:
    "The root AGENTS.md is at most 10,000 bytes, any other AGENTS.md 8,000, and a .claude/rules file or a feature doc (<folder>/docs/<name>.md) 12,000; all of them together at most 820,000.",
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
      if (file.startsWith(".claude/rules/") || isFeatureDoc(file)) {
        return GUIDE_LIMITS.rule;
      }
      return undefined;
    };

    return ({ repo }) => {
      const out: Violation[] = [];
      let total = 0;
      for (const { file, contents } of repo.guides) {
        const limit = limitOf(file);
        const bytes = Buffer.byteLength(contents, "utf8");
        if (limit !== undefined) total += bytes;
        if (limit === undefined || bytes <= limit) continue;
        out.push({
          file,
          line: 0,
          snippet: `${bytes} bytes`,
          message: `${file} is ${bytes} bytes, over its limit of ${limit}: move detail into a doc comment or a test, or cut it.`
        });
      }
      if (total > GUIDE_TOTAL_LIMIT) {
        out.push({
          file: "AGENTS.md",
          line: 0,
          snippet: `${total} bytes in all`,
          message: `The guides, rules and feature docs hold ${total} bytes together, over the limit of ${GUIDE_TOTAL_LIMIT}: make a rule a check or a test title, or cut what a doc comment already says. Do not raise the limit to fit new text.`
        });
      }
      return out;
    };
  }
});
