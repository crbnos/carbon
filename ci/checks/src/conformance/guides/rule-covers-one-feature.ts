// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { frontmatterPaths, loadGuides } from "../../sources/guides";

// A top-level rule is a convention for code anywhere. One whose every paths:
// glob sits below a single feature home (apps/erp/app/modules/<module>/ or
// packages/ee/src/<feature>/, the folder named literally) describes that
// feature, and belongs beside its code where its guide is. A rule with no
// paths:, or with any glob elsewhere, passes. Rules in a subfolder of
// .claude/rules are pointers to a feature's guide and are not checked.
export const ruleCoversOneFeature = defineCheck({
  id: "rule-covers-one-feature",
  description:
    "No top-level .claude/rules file has every paths: glob under one feature home (apps/erp/app/modules/<module>/ or packages/ee/src/<feature>/).",
  provenance: {
    deprecates: "a rule that describes one feature",
    replacedBy: "the feature's AGENTS.md, or a feature doc beside its code",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "Knowledge about one feature in a rule is loaded as a convention for all code and drifts away from the code it describes"
    }
  },
  reads: { repo: loadGuides },
  rule() {
    const homeOf = (glob: string) =>
      /^((?:apps\/erp\/app\/modules|packages\/ee\/src)\/[^/*?[\]{}!]+)\/./.exec(
        glob
      )?.[1];

    return ({ repo }) => {
      const out: Violation[] = [];
      for (const { file, contents } of repo.guides) {
        const name = /^\.claude\/rules\/([^/]+)\.md$/.exec(file)?.[1];
        if (!name) continue;
        const globs = frontmatterPaths(contents);
        const homes = new Set(globs.map(({ glob }) => homeOf(glob)));
        const [home] = homes;
        if (globs.length === 0 || homes.size !== 1 || !home) continue;
        out.push({
          file,
          line: globs[0]?.line ?? 0,
          snippet: home,
          message: `${file} describes one feature (every paths: glob is under ${home}/): move it to ${home}/AGENTS.md, or to ${home}/docs/${name}.md named in the nearest AGENTS.md.`
        });
      }
      return out;
    };
  }
});
