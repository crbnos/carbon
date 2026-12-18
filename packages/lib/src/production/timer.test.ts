// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shared timer Start and End (`@carbon/lib/production/timer`): what each
// refuses on what it read. Their reads and writes are in the database tests
// (tests/integration/mes/operation-timer.test.ts, shop-floor-gates.test.ts,
// next-job-gate.test.ts, operation-writes.test.ts and
// tests/integration/production/machine-occupancy.test.ts).

import { describe, expect, it } from "vitest";
import type { StartGates } from "./start-gates";
import { autoStartType, endRefusal, startGateRefusal } from "./timer";

const OPEN: StartGates = {
  ability: null,
  maintenance: null,
  stepOrder: null,
  nextJob: null,
  machineBusy: null,
  jobPaused: false,
  requirePauseReason: false
};

const refusal = (
  gates: Partial<StartGates>,
  {
    machine = false,
    wrongWorkCenter = null,
    stepOrderError = null
  }: {
    machine?: boolean;
    wrongWorkCenter?: string | null;
    stepOrderError?: unknown;
  } = {}
) =>
  startGateRefusal({
    gates: { ...OPEN, ...gates },
    wrongWorkCenter,
    stepOrderError,
    machine
  });

const heldBy = {
  productionEventId: "pe_other",
  jobOperationId: "op_other",
  jobOperationBatchId: null,
  jobReadableId: "J000010",
  operationDescription: "Conformal coat",
  employeeName: "Test Person",
  isSensor: false
};

describe("startGateRefusal", () => {
  it("lets a Start through when no gate stands", () => {
    expect(refusal({})).toBeNull();
  });

  it("refuses an operation whose job is paused", () => {
    expect(refusal({ jobPaused: true })).toMatchObject({
      ok: false,
      category: "rule",
      message:
        "This job is paused. No time can be logged on it until it's resumed."
    });
  });

  it("refuses a work center that does not run the operation's process", () => {
    expect(
      refusal(
        {},
        {
          wrongWorkCenter:
            "This work center does not run this operation's process"
        }
      )
    ).toMatchObject({
      category: "rule",
      message: "This work center does not run this operation's process"
    });
  });

  it("refuses a work center blocked for maintenance", () => {
    expect(
      refusal({ maintenance: { dispatchReadableId: "MD-1" } })
    ).toMatchObject({
      category: "rule",
      message: "Work center is blocked for maintenance (MD-1)"
    });
  });

  it("refuses an operation that is not its work center's next job", () => {
    expect(
      refusal({
        nextJob: {
          nextJob: "J000014",
          workCenterName: "PCB Lab",
          jobIds: ["job_14"],
          batchIds: []
        }
      })
    ).toMatchObject({
      category: "rule",
      message: "J000014 is next on PCB Lab"
    });
  });

  it("refuses when the earlier steps could not be read", () => {
    const failed = { message: "connection reset" };
    expect(refusal({}, { stepOrderError: failed })).toEqual({
      ok: false,
      category: "internal",
      message: "Could not check this operation's earlier steps",
      cause: failed
    });
  });

  it("refuses unfinished earlier steps under Block, and leaves Warn to the operator", () => {
    expect(
      refusal({ stepOrder: { policy: "Block", steps: ["Prepare"] } })
    ).toEqual({
      ok: false,
      category: "rule",
      message: 'Finish "Prepare" first'
    });
    expect(
      refusal({ stepOrder: { policy: "Warn", steps: ["Prepare"] } })
    ).toBeNull();
  });

  it("refuses a Machine start on a one-job work center another job holds, but not Labor", () => {
    expect(refusal({ machineBusy: heldBy }, { machine: true })).toEqual({
      ok: false,
      category: "conflict",
      message:
        "Machine busy with J000010 (Conformal coat), started by Test Person"
    });
    expect(refusal({ machineBusy: heldBy })).toBeNull();
  });
});

describe("endRefusal", () => {
  const running = { type: "Labor", endTime: null, employeeId: "operator" };

  it("ends the operator's own running timer", () => {
    expect(endRefusal(running, "operator")).toBeNull();
  });

  it("refuses an event that has already ended", () => {
    expect(
      endRefusal({ ...running, endTime: "2026-11-26T10:00:00Z" }, "operator")
    ).toMatchObject({ ok: false, category: "conflict" });
  });

  it.each(["Labor", "Setup"])(
    "refuses to end another operator's %s timer",
    (type) => {
      expect(endRefusal({ ...running, type }, "intruder")).toMatchObject({
        ok: false,
        category: "forbidden"
      });
    }
  );

  it("ends a Machine event another operator started", () => {
    expect(endRefusal({ ...running, type: "Machine" }, "intruder")).toBeNull();
  });
});

describe("autoStartType", () => {
  type Operation = Parameters<typeof autoStartType>[0]["operation"];
  const untouched: Operation = {
    status: "Ready",
    jobOperationBatchId: null,
    setupTime: 0,
    laborTime: 0,
    machineTime: 0
  };
  const typeFor = (
    operation: Partial<Operation>,
    { enabled = true, clocked = false } = {}
  ) =>
    autoStartType({
      enabled,
      clocked,
      operation: { ...untouched, ...operation }
    });

  it.each([
    [{ setupTime: 5, laborTime: 10 }, "Setup"],
    [{ laborTime: 10, machineTime: 3 }, "Labor"],
    [{ machineTime: 3 }, "Machine"],
    [{}, "Labor"]
  ])(
    "starts the first planned type of an untouched operation (%o)",
    (planned, type) => {
      expect(typeFor(planned)).toBe(type);
    }
  );

  it("starts nothing while the company has it off", () => {
    expect(typeFor({}, { enabled: false })).toBeNull();
  });

  it("starts nothing once anyone has clocked time on the operation", () => {
    expect(typeFor({}, { clocked: true })).toBeNull();
  });

  it.each([
    { status: "Done" },
    { status: "Canceled" },
    { jobOperationBatchId: "bat_1" }
  ])("starts nothing for %o", (operation) => {
    expect(typeFor(operation)).toBeNull();
  });
});
