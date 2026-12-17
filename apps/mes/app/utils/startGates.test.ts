// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  autoStartAllowed,
  presentFields,
  type StartGates,
  startBlocked
} from "./startGates";

const open: StartGates = {
  ability: null,
  maintenance: null,
  stepOrder: null,
  nextJob: null,
  machineBusy: null,
  jobPaused: false,
  requirePauseReason: false
};
const occupant = {
  productionEventId: "pe_1",
  jobOperationId: "op_2",
  jobOperationBatchId: null,
  jobReadableId: "J-2",
  operationDescription: null,
  employeeName: null,
  isSensor: true
};

describe("startBlocked", () => {
  it("allows every Start when no gate holds", () => {
    expect(startBlocked(open, "Labor")).toBe(false);
  });

  it("blocks a job that is not next, and its auto-start", () => {
    const gates = {
      ...open,
      nextJob: {
        nextJob: "J-1",
        workCenterName: "Lathe",
        jobIds: ["job_1"],
        batchIds: []
      }
    };
    expect(startBlocked(gates, "Setup")).toBe(true);
    expect(autoStartAllowed(gates)).toBe(false);
  });

  // A paused job is on hold: the operator sees it, but starts no time on it.
  it("blocks every Start on a paused job, and its auto-start", () => {
    const gates = { ...open, jobPaused: true };
    expect(startBlocked(gates, "Setup")).toBe(true);
    expect(startBlocked(gates, "Labor")).toBe(true);
    expect(startBlocked(gates, "Machine")).toBe(true);
    expect(autoStartAllowed(gates)).toBe(false);
  });

  it("blocks step order only under Block, but any step order stops the auto-start", () => {
    const warn = { ...open, stepOrder: { policy: "Warn" as const, steps: [] } };
    const block = {
      ...open,
      stepOrder: { policy: "Block" as const, steps: [] }
    };
    expect(startBlocked(warn, "Labor")).toBe(false);
    expect(startBlocked(block, "Labor")).toBe(true);
    expect(autoStartAllowed(warn)).toBe(false);
  });

  it("blocks only a Machine Start on a busy one-job machine", () => {
    const gates = { ...open, machineBusy: occupant };
    expect(startBlocked(gates, "Machine")).toBe(true);
    expect(startBlocked(gates, "Labor")).toBe(false);
  });
});

describe("presentFields", () => {
  it("drops fields with no value", () => {
    expect(presentFields({ a: "1", b: undefined, c: "" })).toEqual([
      ["a", "1"]
    ]);
  });
});
