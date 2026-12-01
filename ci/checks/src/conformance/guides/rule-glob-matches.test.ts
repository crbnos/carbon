// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { ruleGlobMatches } from "./rule-glob-matches";

const tracked = [
  "apps/erp/app/routes/x+/shipment+/$id.tsx",
  "apps/erp/app/routes/x+/production+/planning.tsx",
  "packages/database/supabase/migrations/20260101000000_x.sql"
];

const found = (file: string, contents: string) =>
  ruleGlobMatches
    .find({ repo: { guides: [{ file, contents }], tracked, generated: [] } })
    .map((v) => `${v.file}:${v.line} ${v.snippet}`);

describe("rule-glob-matches", () => {
  it("rule-glob-matches flags a glob in a block list that matches no tracked file", () => {
    expect(
      found(
        ".claude/rules/shipments.md",
        '---\npaths:\n  - "apps/erp/app/routes/x+/{shipment,receipt}+/**"\n  - "apps/erp/app/routes/x+/shipments+/**"\n---\n\n# Shipments\n'
      )
    ).toEqual([
      ".claude/rules/shipments.md:4 apps/erp/app/routes/x+/shipments+/**"
    ]);
  });

  it("flags a glob in an inline list that matches no tracked file", () => {
    expect(
      found(
        ".claude/rules/migrations.md",
        '---\npaths: ["packages/database/supabase/migrations/**", "packages/database/migrations/**"]\n---\n'
      )
    ).toEqual([
      ".claude/rules/migrations.md:2 packages/database/migrations/**"
    ]);
  });

  it("accepts globs with braces before a literal + that match tracked files", () => {
    expect(
      found(
        ".claude/rules/planning.md",
        "---\npaths:\n  - apps/erp/app/routes/x+/{production,purchasing}+/planning*.tsx\n  - apps/erp/app/routes/x+/{shipment,receipt}+/**\n---\n"
      )
    ).toEqual([]);
  });

  it("reads only the frontmatter of a rule, and no other guide", () => {
    expect(
      found(".claude/rules/notes.md", "# Notes\n\npaths:\n  - nowhere/**\n")
    ).toEqual([]);
    expect(found("AGENTS.md", "---\npaths:\n  - nowhere/**\n---\n")).toEqual(
      []
    );
  });
});
