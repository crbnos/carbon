// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { ruleCoversOneFeature } from "./rule-covers-one-feature";

const rule = (globs: string[], file = ".claude/rules/kanban-system.md") => ({
  file,
  contents: globs.length
    ? `---\npaths:\n${globs.map((glob) => `  - "${glob}"`).join("\n")}\n---\n\n# Rule\n`
    : "# Rule\n"
});

const found = (globs: string[], file?: string) =>
  ruleCoversOneFeature
    .find({ repo: { guides: [rule(globs, file)], tracked: [], generated: [] } })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

describe("rule-covers-one-feature", () => {
  it("rule-covers-one-feature flags a rule whose every glob is under one module", () => {
    expect(
      found([
        "apps/erp/app/modules/inventory/**",
        "apps/erp/app/modules/inventory/ui/Kanbans/**"
      ])
    ).toEqual([
      ".claude/rules/kanban-system.md:3 apps/erp/app/modules/inventory"
    ]);
  });

  it("rule-covers-one-feature flags a rule whose every glob is under one ee feature", () => {
    expect(found(["packages/ee/src/ramp/**/*.ts"])).toEqual([
      ".claude/rules/kanban-system.md:3 packages/ee/src/ramp"
    ]);
  });

  it("says where to move it", () => {
    const [violation] = ruleCoversOneFeature.find({
      repo: {
        guides: [rule(["packages/ee/src/ramp/**"])],
        tracked: [],
        generated: []
      }
    });
    expect(violation?.message).toBe(
      ".claude/rules/kanban-system.md describes one feature (every paths: glob is under packages/ee/src/ramp/): move it to packages/ee/src/ramp/AGENTS.md, or to packages/ee/src/ramp/docs/kanban-system.md named in the nearest AGENTS.md."
    );
  });

  it("accepts globs under two modules, or one module and code elsewhere", () => {
    expect(
      found([
        "apps/erp/app/modules/inventory/**",
        "apps/erp/app/modules/purchasing/**"
      ])
    ).toEqual([]);
    expect(
      found(["apps/erp/app/modules/inventory/**", "packages/database/**"])
    ).toEqual([]);
  });

  it("accepts a wildcard module, a rule with no paths: and a rule in a subfolder", () => {
    expect(found(["apps/erp/app/modules/**/ui/**"])).toEqual([]);
    expect(found([])).toEqual([]);
    expect(
      found(
        ["apps/erp/app/modules/inventory/**"],
        ".claude/rules/feature-guides/kanban-system.md"
      )
    ).toEqual([]);
  });
});
