// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { QueueOperation } from "./next-job";
import { loadStartGates, type StartGatesInput } from "./start-gates";
import { fakeClient } from "./work-unit-test-fixture";

const PCB_LAB = "wc_pcb";
const OFF = {
  stepOrderPolicy: "Off",
  requireNextJob: false,
  requirePauseReason: false
};

function queued(overrides: Partial<QueueOperation>): QueueOperation {
  return {
    id: "op_14",
    jobId: "job_14",
    workCenterId: PCB_LAB,
    priority: 1,
    operationStatus: "Ready",
    jobOperationBatchId: null,
    batchReadableId: null,
    jobReadableId: "J000014",
    ...overrides
  };
}

function setup(
  tables: Record<string, Record<string, unknown>[]> = {},
  { oneJobAtATime = false }: { oneJobAtATime?: boolean } = {}
) {
  return fakeClient(
    {
      companySettings: [{ id: "co", ...OFF }],
      workCenter: [
        {
          id: PCB_LAB,
          companyId: "co",
          name: "PCB Lab",
          locationId: "loc",
          oneJobAtATime
        }
      ],
      ...tables
    },
    {
      get_active_job_operations_by_location: [
        queued({ id: "op_14", priority: 1 }),
        queued({
          id: "op_15",
          jobId: "job_15",
          priority: 2,
          jobReadableId: "J000015"
        })
      ]
    }
  );
}

function input(overrides: Partial<StartGatesInput> = {}): StartGatesInput {
  return {
    companyId: "co",
    employeeId: "emp_1",
    operation: {
      id: "op_15",
      status: "Ready",
      workCenterId: PCB_LAB,
      jobOperationBatchId: null
    },
    jobStatus: "Ready",
    hasTime: false,
    settings: OFF,
    workCenter: { isBlocked: false, blockingDispatchReadableId: null },
    permitted: () => false,
    ...overrides
  };
}

const readTables = (calls: { table: string; op: string }[]) =>
  calls.map((call) => call.table).sort();

describe("loadStartGates", () => {
  it("reads only the ability and the work center when every setting is off", async () => {
    const fake = setup();
    const result = await loadStartGates(fake.client, input());
    expect(result).toEqual({
      stepOrderError: null,
      gates: {
        ability: null,
        maintenance: null,
        stepOrder: null,
        nextJob: null,
        machineBusy: null,
        jobPaused: false,
        requirePauseReason: false
      },
      oneJobAtATime: false
    });
    expect(readTables(fake.calls)).toEqual(["jobOperation", "workCenter"]);
  });

  it("reads the settings itself when the loader has none", async () => {
    const fake = setup();
    await loadStartGates(
      fake.client,
      input({ settings: undefined, workCenter: undefined })
    );
    expect(
      fake.calls.filter((call) => call.table === "companySettings")
    ).toHaveLength(1);
  });

  it("takes the maintenance block from the loader's work center row", async () => {
    const fake = setup();
    const result = await loadStartGates(
      fake.client,
      input({
        workCenter: { isBlocked: true, blockingDispatchReadableId: "MD-1" }
      })
    );
    expect(result.gates.maintenance).toEqual({ dispatchReadableId: "MD-1" });
  });

  it("blocks a Start that is not the work center's next job", async () => {
    const fake = setup();
    const result = await loadStartGates(
      fake.client,
      input({ settings: { ...OFF, requireNextJob: true } })
    );
    expect(result.gates.nextJob).toEqual({
      nextJob: "J000014",
      workCenterName: "PCB Lab",
      jobIds: ["job_14"],
      batchIds: []
    });
  });

  it("names every job and the batch when the next card is a batch", async () => {
    const member = (id: string, jobId: string) =>
      queued({
        id,
        jobId,
        priority: 1,
        jobOperationBatchId: "bat_7",
        batchReadableId: "B000007"
      });
    const { client } = fakeClient(
      {
        companySettings: [{ id: "co", ...OFF }],
        workCenter: [
          { id: PCB_LAB, companyId: "co", name: "PCB Lab", locationId: "loc" }
        ]
      },
      {
        get_active_job_operations_by_location: [
          member("op_12", "job_12"),
          member("op_13", "job_13"),
          queued({ id: "op_15", jobId: "job_15", priority: 2 })
        ]
      }
    );
    const result = await loadStartGates(
      client,
      input({ settings: { ...OFF, requireNextJob: true } })
    );
    expect(result.gates.nextJob).toEqual({
      nextJob: "B000007",
      workCenterName: "PCB Lab",
      jobIds: ["job_12", "job_13"],
      batchIds: ["bat_7"]
    });
  });

  it("never holds a user who may set priorities to the next job", async () => {
    const result = await loadStartGates(
      setup().client,
      input({
        settings: { ...OFF, requireNextJob: true },
        permitted: (gate) => gate["production.priorities"] === "Edit"
      })
    );
    expect(result.gates.nextJob).toBeNull();
  });

  it.each(["Done", "Canceled"])(
    "never holds a %s operation to the next job",
    async (status) => {
      const result = await loadStartGates(
        setup().client,
        input({
          settings: { ...OFF, requireNextJob: true },
          operation: {
            id: "op_15",
            status,
            workCenterId: PCB_LAB,
            jobOperationBatchId: null
          }
        })
      );
      expect(result.gates.nextJob).toBeNull();
    }
  );

  it("never holds an operation with time to the next job", async () => {
    const fake = setup();
    const result = await loadStartGates(
      fake.client,
      input({ settings: { ...OFF, requireNextJob: true }, hasTime: true })
    );
    expect(result.gates.nextJob).toBeNull();
    expect(readTables(fake.calls)).not.toContain(
      "get_active_job_operations_by_location"
    );
  });

  it("reads the batch's time when the loader did not", async () => {
    const fake = setup({
      productionEvent: [
        {
          id: "evt_1",
          companyId: "co",
          jobOperationId: "op_16",
          jobOperationBatchId: "bat_3"
        }
      ]
    });
    const result = await loadStartGates(
      fake.client,
      input({
        settings: { ...OFF, requireNextJob: true },
        operation: {
          id: "op_15",
          status: "Ready",
          workCenterId: PCB_LAB,
          jobOperationBatchId: "bat_3"
        }
      })
    );
    expect(result.gates.nextJob).toBeNull();
  });

  it("names the unfinished earlier steps under Block, unless the operation has time", async () => {
    const tables = {
      jobOperationDependency: [
        { operationId: "op_15", dependsOnId: "op_14", companyId: "co" }
      ],
      jobOperation: [
        {
          id: "op_14",
          companyId: "co",
          description: "Drill",
          order: 1,
          status: "Ready"
        }
      ]
    };
    const settings = { ...OFF, stepOrderPolicy: "Block" };
    const blocked = await loadStartGates(
      setup(tables).client,
      input({ settings })
    );
    expect(blocked.gates.stepOrder).toEqual({
      policy: "Block",
      steps: ["Drill"]
    });
    const clocked = await loadStartGates(
      setup(tables).client,
      input({ settings, hasTime: true })
    );
    expect(clocked.gates.stepOrder).toBeNull();
  });

  it("reads the operation's time itself when the caller has none, and never gates one with time", async () => {
    const tables = {
      jobOperationDependency: [
        { operationId: "op_15", dependsOnId: "op_14", companyId: "co" }
      ],
      jobOperation: [
        {
          id: "op_14",
          companyId: "co",
          description: "Drill",
          order: 1,
          status: "Ready"
        }
      ],
      productionEvent: [
        { id: "evt_1", companyId: "co", jobOperationId: "op_15" }
      ]
    };
    const result = await loadStartGates(
      setup(tables).client,
      input({
        settings: { ...OFF, stepOrderPolicy: "Block", requireNextJob: true },
        hasTime: undefined
      })
    );
    expect(result.gates.stepOrder).toBeNull();
    expect(result.gates.nextJob).toBeNull();
    expect(result.stepOrderError).toBeNull();
  });

  it("applies maintenance and machine time to the work center the Start runs on", async () => {
    const fake = fakeClient({
      companySettings: [{ id: "co", ...OFF }],
      workCenter: [
        { id: PCB_LAB, companyId: "co", name: "PCB Lab", locationId: "loc" },
        { id: "wc_2", companyId: "co", oneJobAtATime: true }
      ],
      workCentersWithBlockingStatus: [
        {
          id: "wc_2",
          companyId: "co",
          isBlocked: true,
          blockingDispatchReadableId: "MD-2"
        }
      ],
      workCenterOccupancy: [
        {
          workCenterId: "wc_2",
          companyId: "co",
          productionEventId: "evt_9",
          jobOperationId: "op_14",
          jobOperationBatchId: null,
          jobReadableId: "J000014",
          operationDescription: "Drill",
          employeeName: "Sam",
          isSensor: false
        }
      ]
    });
    const result = await loadStartGates(
      fake.client,
      input({ workCenterId: "wc_2", workCenter: undefined })
    );
    expect(result.gates.maintenance).toEqual({ dispatchReadableId: "MD-2" });
    expect(result.gates.machineBusy?.jobReadableId).toBe("J000014");
    expect(result.oneJobAtATime).toBe(true);
  });

  it("asks for a pause reason only when the setting is on and a reason exists", async () => {
    const settings = { ...OFF, requirePauseReason: true };
    const none = await loadStartGates(setup().client, input({ settings }));
    expect(none.gates.requirePauseReason).toBe(false);
    const some = await loadStartGates(
      setup({ pauseReason: [{ id: "pr_1", companyId: "co" }] }).client,
      input({ settings })
    );
    expect(some.gates.requirePauseReason).toBe(true);
  });

  it("names another job's machine time on a one-job work center", async () => {
    const fake = setup(
      {
        workCenterOccupancy: [
          {
            workCenterId: PCB_LAB,
            companyId: "co",
            productionEventId: "evt_9",
            jobOperationId: "op_14",
            jobOperationBatchId: null,
            jobReadableId: "J000014",
            operationDescription: "Drill",
            employeeName: "Sam",
            isSensor: false
          }
        ]
      },
      { oneJobAtATime: true }
    );
    const result = await loadStartGates(fake.client, input());
    expect(result.oneJobAtATime).toBe(true);
    expect(result.gates.machineBusy?.jobReadableId).toBe("J000014");
  });
});
