// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it } from "vitest";
import { getWorkerConcurrency, type Machine, workersFor } from "./machine";

const idle16: Machine = { cores: 16, idleCores: 15.7, memoryGB: 60 };
const browser = { cores: 2, memoryGB: 1.5 };

describe("workersFor", () => {
  it("gives an idle machine a worker for every share of its cores", () => {
    expect(workersFor(idle16, browser).count).toBe(8);
  });

  it("gives a busy machine only what its idle cores carry", () => {
    const busy: Machine = { cores: 14, idleCores: 3.2, memoryGB: 9 };
    expect(workersFor(busy, browser)).toEqual({
      count: 1,
      reason: "14 cores, 3.2 idle, 9.0 GB free: limited by cores"
    });
  });

  it("stops at the memory the workers would need", () => {
    const short: Machine = { ...idle16, memoryGB: 4 };
    expect(workersFor(short, browser).count).toBe(2);
  });

  it("stops at the cap where more workers stopped helping", () => {
    const result = workersFor(idle16, { cores: 1, memoryGB: 0.5, max: 5 });
    expect(result.count).toBe(5);
    expect(result.reason).toMatch(/limited by its cap of 5$/);
  });

  it("stops at the cores Docker gives the stack the workers share", () => {
    const capped: Machine = { ...idle16, dockerCores: 1 };
    const stack = { cores: 1, memoryGB: 0.7, dockerCores: 0.5, max: 5 };
    expect(workersFor(capped, stack)).toEqual({
      count: 2,
      reason:
        "16 cores, 15.7 idle, 60.0 GB free, Docker 1 cores: limited by Docker's cores (give it more in OrbStack or Docker Desktop)"
    });
    expect(workersFor({ ...idle16, dockerCores: 8 }, stack).count).toBe(5);
    // A run that does not know Docker's cores sizes by the host's.
    expect(workersFor(idle16, stack).count).toBe(5);
  });

  it("starts one worker on a machine with nothing free", () => {
    const full: Machine = { cores: 4, idleCores: 0, memoryGB: 0.2 };
    expect(workersFor(full, browser).count).toBe(1);
  });
});

describe("getWorkerConcurrency", () => {
  afterEach(() => {
    delete process.env.CARBON_UNIT_PROBE_WORKERS;
  });

  it("takes the count a person or the run's first decision set", () => {
    process.env.CARBON_UNIT_PROBE_WORKERS = "3";
    const lines: string[] = [];
    expect(
      getWorkerConcurrency("unit-probe", browser, { log: (l) => lines.push(l) })
    ).toBe(3);
    expect(lines).toEqual([]);
  });

  it("decides once, says why, and leaves the count for child processes", () => {
    const lines: string[] = [];
    const count = getWorkerConcurrency("unit-probe", browser, {
      log: (l) => lines.push(l)
    });
    expect(process.env.CARBON_UNIT_PROBE_WORKERS).toBe(String(count));
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^unit-probe: ${count} workers \\(\\d+ cores, `)
      )
    ]);
  });
});
