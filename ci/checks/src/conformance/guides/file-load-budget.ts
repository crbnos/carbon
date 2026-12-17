// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { loadFileLoads } from "../../sources/guides";

/**
 * The most guide and rule text one source file may load, in bytes. It is
 * about how much an agent reads before one edit, so it does not grow with the
 * repo: a new module adds files, not load per file. It was set just above the
 * heaviest file on the day the check was added (a service file, 67 KB), not
 * measured against agent quality. Lower it when a broad rule is narrowed.
 * Raise it only when every rule the file loads is about that file, and say
 * so in the commit. Raised from 70 KB to 75 KB for react-patterns and
 * react-composition, which are about every .tsx file they load for.
 */
export const FILE_LOAD_LIMIT = 75_000;

// guide-size-budget caps each file. This caps their sum: a rule whose paths:
// is a whole app loads for thousands of files, and ten such rules bury the
// one that matters for the file being edited.
export const fileLoadBudget = defineCheck({
  id: "file-load-budget",
  description:
    "The AGENTS.md files above a source file plus every rule whose paths: matches it are at most FILE_LOAD_LIMIT bytes.",
  provenance: {
    deprecates: "a rule whose paths: glob is a whole app or package",
    replacedBy: "a glob for the files the rule is about",
    since: "2026-12-02",
    guards: {
      rule: ".claude/rules/keep-sources-in-sync.md",
      reason:
        "Every rule that loads for a file is read before the file is edited, and each one that is not about that file takes attention from the ones that are"
    }
  },
  reads: { loads: loadFileLoads },
  rule() {
    return ({ loads }) => {
      // One violation per set of guides and rules, not one per file.
      const worst = new Map<
        string,
        { file: string; bytes: number; count: number }
      >();
      for (const { file, sources } of loads) {
        const bytes = sources.reduce((sum, source) => sum + source.bytes, 0);
        if (bytes <= FILE_LOAD_LIMIT) continue;
        // Largest first, so the first name is the first thing to narrow.
        const key = [...sources]
          .sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file))
          .map((source) => `${source.file} (${source.bytes})`)
          .join(", ");
        const seen = worst.get(key);
        if (seen) seen.count += 1;
        else worst.set(key, { file, bytes, count: 1 });
      }
      return [...worst.entries()].map(
        ([key, { file, bytes, count }]): Violation => ({
          file,
          line: 0,
          snippet: `${bytes} bytes`,
          message: `${file} loads ${bytes} bytes of guides and rules, over the limit of ${FILE_LOAD_LIMIT} (${count} file${count === 1 ? "" : "s"} load the same set): narrow the paths: of a rule that is not about this file, or shorten one. Raise FILE_LOAD_LIMIT only if every rule below is about this file. Loaded, largest first: ${key}`
        })
      );
    };
  }
});
