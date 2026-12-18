// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A screen's Start gates are loader state: these entries reload it when what
// lifts a gate changes elsewhere.
import { describe, expect, it } from "vitest";
import {
  jobHoldRealtime,
  machineOccupancyRealtime,
  nextBatchStatusRealtime,
  nextJobRealtime,
  nextJobStatusRealtime,
  operationMaintenanceRealtime,
  startGateRealtime,
  stepOrderRealtime
} from "./handle";

const filterOf = (entry: typeof stepOrderRealtime, data: unknown) =>
  typeof entry === "object" &&
  "filter" in entry &&
  typeof entry.filter === "function"
    ? entry.filter({ data, params: {} })
    : undefined;

describe("gate realtime", () => {
  const data = (gates: Record<string, unknown>) => ({
    gates,
    job: { id: "job_1" },
    operation: { workCenterId: "wc_1" }
  });

  it("follows the job's operations while step order blocks", () => {
    expect(
      filterOf(
        stepOrderRealtime,
        data({ stepOrder: { policy: "Block", steps: ["A"] } })
      )
    ).toBe("jobId=eq.job_1");
    expect(filterOf(stepOrderRealtime, data({ stepOrder: null }))).toBe(false);
  });

  const nextJob = {
    nextJob: "J-1",
    workCenterName: "Lathe",
    jobIds: ["job_9"],
    batchIds: ["bat_9"]
  };

  it("follows the work center's operations while the next-job rule blocks", () => {
    expect(filterOf(nextJobRealtime, data({ nextJob }))).toBe(
      "workCenterId=eq.wc_1"
    );
    expect(filterOf(nextJobRealtime, data({ nextJob: null }))).toBe(false);
  });

  it("follows the next job itself, so pausing or cancelling it lifts the block", () => {
    expect(filterOf(nextJobStatusRealtime, data({ nextJob }))).toBe(
      "id=in.(job_9)"
    );
    expect(filterOf(nextJobStatusRealtime, data({ nextJob: null }))).toBe(
      false
    );
  });

  it("follows the next batch, so un-releasing it lifts the block", () => {
    expect(filterOf(nextBatchStatusRealtime, data({ nextJob }))).toBe(
      "id=in.(bat_9)"
    );
    expect(
      filterOf(
        nextBatchStatusRealtime,
        data({ nextJob: { ...nextJob, batchIds: [] } })
      )
    ).toBe(false);
  });

  it("follows the operation's own job, so pausing or resuming it sets or lifts the hold", () => {
    expect(filterOf(jobHoldRealtime, data({}))).toBe("id=eq.job_1");
    expect(filterOf(jobHoldRealtime, { gates: {} })).toBe(false);
  });

  it("is one list every operation screen shares", () => {
    expect(startGateRealtime).toEqual([
      jobHoldRealtime,
      operationMaintenanceRealtime,
      machineOccupancyRealtime,
      stepOrderRealtime,
      nextJobRealtime,
      nextJobStatusRealtime,
      nextBatchStatusRealtime
    ]);
  });
});
