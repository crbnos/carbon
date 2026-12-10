// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  addBulkActionCounts,
  bulkActionProblemsBody,
  bulkActionTitle,
  bulkActionTruncatedBody,
  collectRowIds,
  MAX_BULK_PROBLEMS
} from "./bulk";

describe("addBulkActionCounts problems", () => {
  it("keeps every slice's problem lines in order", () => {
    expect(
      addBulkActionCounts(
        { done: 1, skipped: 0, failed: 1, problems: ["J1: no operations"] },
        {
          done: 2,
          skipped: 0,
          failed: 0,
          problems: ["J2 (done): PO failed"],
          problemCount: 1
        }
      )
    ).toEqual({
      done: 3,
      skipped: 0,
      failed: 1,
      problems: ["J1: no operations", "J2 (done): PO failed"],
      problemCount: 2
    });
  });

  it("keeps the first lines and counts the rest", () => {
    const many = Array.from(
      { length: MAX_BULK_PROBLEMS },
      (_, i) => `J${i}: failed`
    );
    const sum = addBulkActionCounts(
      { done: 0, skipped: 0, failed: MAX_BULK_PROBLEMS, problems: many },
      { done: 0, skipped: 0, failed: 5, problems: ["late"], problemCount: 5 }
    );
    expect(sum.problems).toEqual(many);
    expect(sum.problemCount).toBe(MAX_BULK_PROBLEMS + 5);
    expect(bulkActionProblemsBody(sum)).toMatch(/\nand 5 more$/);
  });

  it("has no body without problems", () => {
    expect(
      bulkActionProblemsBody({ done: 3, skipped: 0, failed: 0 })
    ).toBeUndefined();
  });
});

describe("collectRowIds", () => {
  it("drops rows without an id and ids it already holds", () => {
    const ids = new Set<string>(["a"]);
    collectRowIds(
      ids,
      [{ id: "a" }, { id: null }, { id: "" }, {}, { id: 7 }, { id: "c" }],
      "id"
    );
    expect([...ids]).toEqual(["a", "7", "c"]);
  });
});

describe("bulkActionTitle", () => {
  it("names the action and every count", () => {
    expect(
      bulkActionTitle("Release jobs", { done: 1200, skipped: 3, failed: 0 })
    ).toBe("Release jobs finished: 1,200 done, 3 skipped, 0 failed");
  });
});

describe("bulkActionTruncatedBody", () => {
  it("names the action's own row limit", () => {
    expect(bulkActionTruncatedBody(2000)).toContain("first 2,000");
  });
});
