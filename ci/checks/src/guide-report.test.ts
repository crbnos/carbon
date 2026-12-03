// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { guideReport } from "./guide-report";
import type { FileLoad } from "./sources/guides";

const root = { file: "AGENTS.md", bytes: 9_000 };
const wide = { file: ".claude/rules/coding-conventions.md", bytes: 5_000 };
const narrow = { file: ".claude/rules/authz-manifest.md", bytes: 8_000 };

const loads: FileLoad[] = [
  { file: "apps/erp/app/a.ts", sources: [root, wide] },
  { file: "apps/erp/app/b.ts", sources: [root, wide] },
  {
    file: "packages/database/src/authz/manifest.ts",
    sources: [root, wide, narrow]
  }
];

describe("guideReport", () => {
  it("names the heaviest file and the typical load", () => {
    const report = guideReport(loads);
    expect(report.files).toBe(3);
    expect(report.max).toEqual({
      bytes: 22_000,
      file: "packages/database/src/authz/manifest.ts"
    });
    expect(report.median).toBe(14_000);
    expect(report.heaviest.map(({ file }) => file)).toEqual([
      "AGENTS.md",
      ".claude/rules/authz-manifest.md",
      ".claude/rules/coding-conventions.md"
    ]);
  });

  it("ranks a rule by its size times the files it loads for, not by size", () => {
    expect(guideReport(loads).costliest.map(({ file }) => file)).toEqual([
      "AGENTS.md",
      ".claude/rules/coding-conventions.md",
      ".claude/rules/authz-manifest.md"
    ]);
  });
});
