// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isJobSort, sortJobs } from "./jobSort";

const jobs = [
  { id: "a", dueDate: null, releasedDate: "2026-12-10T08:00:00+00:00" },
  { id: "b", dueDate: "2026-12-30", releasedDate: null },
  { id: "c", dueDate: "2026-12-24", releasedDate: "2026-12-20T08:00:00+00:00" },
  { id: "d", dueDate: "2026-12-30", releasedDate: "2026-12-01T08:00:00+00:00" }
];

describe("sortJobs", () => {
  it.each([
    ["due", ["c", "b", "d", "a"]],
    ["oldest", ["d", "a", "c", "b"]],
    ["newest", ["c", "a", "d", "b"]]
  ] as const)("sorts by %s, with undated jobs last", (sort, expected) => {
    expect(sortJobs(jobs, sort).map((job) => job.id)).toEqual(expected);
  });
});

describe("isJobSort", () => {
  it("rejects unknown stored values", () => {
    expect(isJobSort("newest")).toBe(true);
    expect(isJobSort("toString")).toBe(false);
    expect(isJobSort(null)).toBe(false);
  });
});
