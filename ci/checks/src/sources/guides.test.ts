// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { frontmatterPaths, isFeatureDoc, isRule, isSkill } from "./guides";

describe("frontmatterPaths", () => {
  it("reads a block list, quoted or not, with each glob's line", () => {
    expect(
      frontmatterPaths(
        '---\ndescription: x\npaths:\n  - "apps/erp/app/routes/x+/shipment+/**"\n  - packages/kv/**\n---\n\n# Shipments\n'
      )
    ).toEqual([
      { glob: "apps/erp/app/routes/x+/shipment+/**", line: 4 },
      { glob: "packages/kv/**", line: 5 }
    ]);
  });

  it("reads an inline list", () => {
    expect(
      frontmatterPaths(
        '---\npaths: ["packages/database/supabase/migrations/**", "packages/kv/**"]\n---\n'
      )
    ).toEqual([
      { glob: "packages/database/supabase/migrations/**", line: 2 },
      { glob: "packages/kv/**", line: 2 }
    ]);
  });

  it("reads nothing outside the frontmatter", () => {
    expect(frontmatterPaths("# Notes\n\npaths:\n  - nowhere/**\n")).toEqual([]);
    expect(
      frontmatterPaths("---\ndescription: x\n---\n\npaths:\n  - nowhere/**\n")
    ).toEqual([]);
  });
});

describe("isFeatureDoc", () => {
  it("is a docs/<name>.md under apps, packages, contrib or crates", () => {
    expect(
      isFeatureDoc("apps/erp/app/modules/inventory/docs/kanban-system.md")
    ).toBe(true);
    expect(isFeatureDoc("packages/dev/docs/dev-shared-redis.md")).toBe(true);
    expect(isFeatureDoc("crates/optimize/docs/x.md")).toBe(true);
  });

  it("is not the docs site, .ai/docs, a nested file or a non-Markdown file", () => {
    expect(isFeatureDoc("docs/content/guide.md")).toBe(false);
    expect(isFeatureDoc(".ai/docs/outer-loop.md")).toBe(false);
    expect(isFeatureDoc("packages/dev/docs/sub/x.md")).toBe(false);
    expect(isFeatureDoc("packages/dev/docs/x.mdx")).toBe(false);
    expect(isFeatureDoc("packages/dev/AGENTS.md")).toBe(false);
  });
});

describe("isRule", () => {
  it("is any .md under .claude/rules, a subfolder's pointer rules included", () => {
    expect(isRule(".claude/rules/concurrency.md")).toBe(true);
    expect(isRule(".claude/rules/feature-guides/kanban-system.md")).toBe(true);
  });

  it("is not a file outside .claude/rules or a non-Markdown file", () => {
    expect(isRule(".claude/skills/plan/SKILL.md")).toBe(false);
    expect(isRule(".claude/rules/notes.txt")).toBe(false);
    expect(isRule("AGENTS.md")).toBe(false);
  });
});

describe("isSkill", () => {
  it("is a project skill's SKILL.md or a Markdown reference inside it", () => {
    expect(isSkill(".claude/skills/fix/SKILL.md")).toBe(true);
    expect(isSkill(".claude/skills/carbon-design/references/forms.md")).toBe(
      true
    );
  });

  it("is not the skills index, a script or a file outside .claude/skills", () => {
    expect(isSkill(".claude/skills/README.md")).toBe(false);
    expect(isSkill(".claude/skills/translate/scripts/lib-po.mjs")).toBe(false);
    expect(isSkill(".claude/rules/testing.md")).toBe(false);
  });
});
