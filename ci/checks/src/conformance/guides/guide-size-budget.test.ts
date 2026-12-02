// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  GUIDE_LIMITS,
  GUIDE_TOTAL_LIMIT,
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

  it("guide-size-budget flags guides that are each in budget but too large together", () => {
    const count = Math.floor(GUIDE_TOTAL_LIMIT / 8_000) + 1;
    const violations = guideSizeBudget.find({
      repo: {
        guides: Array.from({ length: count }, (_, index) => ({
          file: `packages/p${index}/AGENTS.md`,
          contents: "x".repeat(8_000)
        })),
        tracked: [],
        generated: []
      }
    });
    expect(violations.map((v) => v.snippet)).toEqual([
      `${count * 8_000} bytes in all`
    ]);
  });

  it("a size limit is lowered, never raised: a full guide gives a line to a check, a test or a doc comment", () => {
    expect(GUIDE_LIMITS.root).toBeLessThanOrEqual(10_000);
    expect(GUIDE_LIMITS.guide).toBeLessThanOrEqual(8_000);
    expect(GUIDE_LIMITS.rule).toBeLessThanOrEqual(12_000);
    expect(GUIDE_TOTAL_LIMIT).toBeLessThanOrEqual(820_000);
  });
});
