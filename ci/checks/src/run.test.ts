// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { newViolations } from "./run";

// The gate alone, so it runs once per CI run: the Lint job's "Conformance
// checks" step and the pre-commit hook run this file by name, and the
// package's `test` script excludes it, so the Test job's `pnpm test` does not
// scan the whole repo a second time. `runChecks` and `findOnWorkers` are
// tested in `run-checks.test.ts`, which `pnpm test` does run.
describe("conformance gate (real migrations vs baseline)", () => {
  // Whole-repo scan (every check, oxlint over the apps): ~6s on a laptop.
  // When it shared CI's Test job with every other suite and `erp:build` it
  // took 40-110s and sometimes passed 120s; the margin stays for slow runners.
  it(
    "introduces no NEW deprecated patterns beyond the committed baseline",
    {
      timeout: 300_000
    },
    async () => {
      const fresh = await newViolations();
      const detail = fresh
        .map(
          (f) =>
            `  ${f.checkId}  ${f.violation.file}:${f.violation.line}  ${f.violation.snippet}\n    ${f.violation.message}`
        )
        .join("\n");
      expect(fresh, `New conformance violations:\n${detail}`).toHaveLength(0);
    }
  );
});
