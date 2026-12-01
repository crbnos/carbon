// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { isFeatureDoc, loadGuides } from "../../sources/guides";

// Nothing loads a feature doc on its own: an agent reads it because the
// nearest AGENTS.md at or above the folder that holds its docs/ names it. A
// doc that guide does not name is found by nobody. The root AGENTS.md does not
// count: it is a map of guides, not of features.
export const featureDocLinked = defineCheck({
  id: "feature-doc-linked",
  description:
    "Every feature doc (<folder>/docs/<name>.md) is named by its full path in the nearest AGENTS.md at or above <folder>, below the repo root.",
  provenance: {
    deprecates: "a feature doc no guide names",
    replacedBy: "a line naming the doc in the nearest AGENTS.md",
    since: "2026-12-01",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "An agent reads a feature doc only when a guide sends it there, so an unnamed doc is written for nobody"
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
        if (!isFeatureDoc(file)) continue;
        const folder = file.slice(0, file.lastIndexOf("/docs/"));
        let guide: string | undefined;
        for (
          let dir = folder;
          dir !== "";
          dir = dir.slice(0, Math.max(dir.lastIndexOf("/"), 0))
        ) {
          if (contentsOf.has(`${dir}/AGENTS.md`)) {
            guide = `${dir}/AGENTS.md`;
            break;
          }
        }
        if (guide && contentsOf.get(guide)?.includes(file)) continue;
        out.push({
          file,
          line: 0,
          snippet: file,
          message: guide
            ? `No guide sends an agent to ${file}: name it by this full path in ${guide}.`
            : `No AGENTS.md is at or above ${folder}: create ${folder}/AGENTS.md (with a CLAUDE.md of @AGENTS.md beside it) that names ${file}.`
        });
      }
      return out;
    };
  }
});
