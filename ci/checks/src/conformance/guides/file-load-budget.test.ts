// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { FileLoad } from "../../sources/guides";
import { FILE_LOAD_LIMIT, fileLoadBudget } from "./file-load-budget";

const load = (file: string, ...bytes: number[]): FileLoad => ({
  file,
  sources: bytes.map((size, index) => ({
    file: index === 0 ? "AGENTS.md" : `.claude/rules/rule-${index}.md`,
    bytes: size
  }))
});

const found = (loads: FileLoad[]) =>
  fileLoadBudget.find({ loads }).map((v) => `${v.file} ${v.snippet}`);

describe("file-load-budget", () => {
  it("file-load-budget flags a file whose guides and rules sum over the limit", () => {
    expect(
      found([load("apps/erp/app/a.ts", 9_000, FILE_LOAD_LIMIT - 8_999)])
    ).toEqual([`apps/erp/app/a.ts ${FILE_LOAD_LIMIT + 1} bytes`]);
  });

  it("accepts a file exactly at the limit", () => {
    expect(
      found([load("apps/erp/app/a.ts", 9_000, FILE_LOAD_LIMIT - 9_000)])
    ).toEqual([]);
  });

  it("reports files that load the same set once, with how many they are", () => {
    const violations = fileLoadBudget.find({
      loads: [
        load("apps/erp/app/a.ts", FILE_LOAD_LIMIT, 1),
        load("apps/erp/app/b.ts", FILE_LOAD_LIMIT, 1)
      ]
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("2 files load the same set");
    expect(violations[0]?.message).toContain(
      `AGENTS.md (${FILE_LOAD_LIMIT}), .claude/rules/rule-1.md (1)`
    );
  });

  it("the load limit is lowered, never raised: narrow a rule that is not about the file", () => {
    expect(FILE_LOAD_LIMIT).toBeLessThanOrEqual(70_000);
  });
});
