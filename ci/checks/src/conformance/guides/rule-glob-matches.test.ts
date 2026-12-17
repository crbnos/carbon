// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { RuleGlob } from "../../sources/guides";
import { ruleGlobMatches } from "./rule-glob-matches";

const glob = (line: number, pattern: string, matched: number): RuleGlob => ({
  file: ".claude/rules/shipments.md",
  line,
  glob: pattern,
  matched
});

const found = (globs: RuleGlob[]) =>
  ruleGlobMatches
    .find({ globs })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

describe("rule-glob-matches", () => {
  it("rule-glob-matches flags a glob that matches no tracked file", () => {
    expect(
      found([
        glob(3, "apps/erp/app/routes/x+/shipment+/**", 12),
        glob(4, "apps/erp/app/routes/x+/shipments+/**", 0)
      ])
    ).toEqual([
      ".claude/rules/shipments.md:4 apps/erp/app/routes/x+/shipments+/**"
    ]);
  });

  it("rule-glob-matches flags a brace group before + and asks for one line per folder", () => {
    const [violation] = ruleGlobMatches.find({
      globs: [glob(3, "apps/erp/app/routes/x+/{shipment,receipt}+/**", 0)]
    });
    expect(violation?.snippet).toBe(
      "apps/erp/app/routes/x+/{shipment,receipt}+/**"
    );
    expect(violation?.message).toContain("write one line per folder");
  });

  it("accepts globs that match at least one tracked file", () => {
    expect(
      found([
        glob(3, "apps/erp/app/routes/x+/shipment+/**", 12),
        glob(4, "packages/database/supabase/migrations/**", 1)
      ])
    ).toEqual([]);
  });
});
