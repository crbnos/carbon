// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isJobSort, sortJobs } from "./jobSort";

const jobs = [
  { jobId: "J1000", releasedDate: "2026-12-01T08:00:00+00:00" },
  { jobId: "J999", releasedDate: "2026-12-20T08:00:00+00:00" },
  { jobId: "J1002", releasedDate: null },
  { jobId: "J1001", releasedDate: "2026-12-01T08:00:00+00:00" }
];
const ids = (sort: Parameters<typeof sortJobs>[1]) =>
  sortJobs(jobs, sort).map((job) => job.jobId);

describe("sortJobs", () => {
  it("orders job numbers numerically in both directions", () => {
    expect(ids("jobIdAsc")).toEqual(["J999", "J1000", "J1001", "J1002"]);
    expect(ids("jobIdDesc")).toEqual(["J1002", "J1001", "J1000", "J999"]);
  });

  it("puts the latest release first, ties by highest job number, unreleased last", () => {
    expect(ids("releasedDesc")).toEqual(["J999", "J1001", "J1000", "J1002"]);
  });
});

describe("isJobSort", () => {
  it("rejects unknown stored values", () => {
    expect(isJobSort("jobIdDesc")).toBe(true);
    expect(isJobSort("toString")).toBe(false);
    expect(isJobSort(null)).toBe(false);
  });
});
