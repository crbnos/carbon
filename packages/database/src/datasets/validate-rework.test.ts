// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { satellite } from "./data/satellite/index.ts";
import type { Dataset, JobSpec } from "./types.ts";
import { validateDataset } from "./validate.ts";

// A copy of satellite with its rework job patched. Only the touched arrays
// are copied: the dataset holds functions structuredClone refuses.
function withReworkJob(patch: Partial<JobSpec>): Dataset {
  return {
    ...satellite,
    production: {
      ...satellite.production,
      jobs: satellite.production.jobs.map((job) =>
        job.key === "rework-wheel" ? { ...job, ...patch } : job
      )
    }
  };
}

const reworkViolations = (dataset: Dataset) =>
  validateDataset(dataset).filter((v) => v.includes('"rework-wheel"'));

describe("validateDataset: rework jobs", () => {
  it("accepts the seeded rework job", () => {
    expect(reworkViolations(satellite)).toEqual([]);
  });

  it("rejects a rework job that is not Planned", () => {
    expect(reworkViolations(withReworkJob({ status: "Draft" }))).toEqual([
      expect.stringContaining("a rework job is seeded Planned")
    ]);
  });

  it("rejects a unit that is not in stock", () => {
    expect(
      reworkViolations(
        withReworkJob({
          reworkUnits: [
            { readableId: "RW010-SN-0053", quantity: 1 },
            { readableId: "RW010-SN-9999", quantity: 1 }
          ]
        })
      )
    ).toEqual([expect.stringContaining("not a lot or serial in stock")]);
  });

  it("rejects a unit of another item, and one that is not Available", () => {
    expect(
      reworkViolations(
        withReworkJob({
          reworkUnits: [
            { readableId: "RW010-SN-0053", quantity: 1 },
            { readableId: "LOT-BAT-2609", quantity: 1 }
          ]
        })
      )
    ).toEqual([
      expect.stringContaining('not the job\'s "RW-010"'),
      expect.stringContaining("is not Available")
    ]);
  });

  it("rejects the same serial twice", () => {
    expect(
      reworkViolations(
        withReworkJob({
          reworkUnits: [
            { readableId: "RW010-SN-0053", quantity: 1 },
            { readableId: "RW010-SN-0053", quantity: 1 }
          ]
        })
      )
    ).toEqual([expect.stringContaining("already on a rework job")]);
  });

  it("rejects units that do not add up to the job quantity", () => {
    expect(reworkViolations(withReworkJob({ quantity: 3 }))).toEqual([
      expect.stringContaining("add up to 2, not the job quantity 3")
    ]);
  });
});
