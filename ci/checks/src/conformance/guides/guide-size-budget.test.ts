// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  FEATURE_DOCS_PER_GUIDE_LIMIT,
  guideSizeBudget
} from "./guide-size-budget";

const found = (file: string, bytes: number) =>
  guideSizeBudget
    .find({
      repo: {
        guides: [{ file, contents: "x".repeat(bytes) }],
        tracked: [],
        generated: []
      }
    })
    .map((v) => `${v.file} ${v.snippet}`);

describe("guide-size-budget", () => {
  it("guide-size-budget flags a guide or rule over its limit", () => {
    expect(found("AGENTS.md", 10_001)).toEqual(["AGENTS.md 10001 bytes"]);
    expect(found("apps/assembler/AGENTS.md", 8_001)).toEqual([
      "apps/assembler/AGENTS.md 8001 bytes"
    ]);
    expect(found(".claude/rules/concurrency.md", 12_001)).toEqual([
      ".claude/rules/concurrency.md 12001 bytes"
    ]);
    expect(
      found(".claude/rules/feature-guides/kanban-system.md", 12_001)
    ).toEqual([".claude/rules/feature-guides/kanban-system.md 12001 bytes"]);
  });

  it("guide-size-budget flags a feature doc over the limit of a rule", () => {
    expect(
      found("apps/erp/app/modules/inventory/docs/kanban-system.md", 12_001)
    ).toEqual([
      "apps/erp/app/modules/inventory/docs/kanban-system.md 12001 bytes"
    ]);
    expect(
      found("apps/erp/app/modules/inventory/docs/kanban-system.md", 12_000)
    ).toEqual([]);
  });

  it("accepts each at its limit, and a CLAUDE.md of any size", () => {
    expect(found("AGENTS.md", 10_000)).toEqual([]);
    expect(found("packages/kv/AGENTS.md", 8_000)).toEqual([]);
    expect(found(".claude/rules/concurrency.md", 12_000)).toEqual([]);
    expect(found("CLAUDE.md", 50_000)).toEqual([]);
  });

  it("says the size, the limit and how to fix it", () => {
    const [violation] = guideSizeBudget.find({
      repo: {
        guides: [
          { file: "packages/kv/AGENTS.md", contents: "é".repeat(4_001) }
        ],
        tracked: [],
        generated: []
      }
    });
    expect(violation?.message).toBe(
      "packages/kv/AGENTS.md is 8002 bytes, over its limit of 8000: move detail into a doc comment or a test, or cut it."
    );
  });

  it("guide-size-budget flags the feature docs of one guide that are too large together", () => {
    const doc = (folder: string, name: string) => ({
      file: `${folder}docs/${name}.md`,
      contents: "x".repeat(12_000)
    });
    const sales = "apps/erp/app/modules/sales/";
    const violations = guideSizeBudget.find({
      repo: {
        guides: [
          { file: "AGENTS.md", contents: "" },
          { file: `${sales}AGENTS.md`, contents: "" },
          ...["a", "b", "c", "d", "e"].map((name) => doc(sales, name)),
          // Its own guide, so its own budget.
          { file: `${sales}ui/Quotes/AGENTS.md`, contents: "" },
          doc(`${sales}ui/Quotes/`, "f")
        ],
        tracked: [],
        generated: []
      }
    });
    expect(violations.map((v) => `${v.file} ${v.snippet}`)).toEqual([
      `${sales}AGENTS.md ${5 * 12_000} bytes of feature docs`
    ]);
    expect(FEATURE_DOCS_PER_GUIDE_LIMIT).toBe(4 * 12_000);
  });
});
