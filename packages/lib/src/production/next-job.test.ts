// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Next up: each work center's next job, and the gate that holds a worker to it.

import { describe, expect, it } from "vitest";
import {
  type NextUp,
  nextJobAllows,
  nextJobBlockOf,
  nextJobExempt,
  nextUpByWorkCenter,
  type QueueOperation
} from "./next-job";

const PCB_LAB = "wc_pcb";
const PAINT_BOOTH = "wc_paint";

function queued(overrides: Partial<QueueOperation> = {}): QueueOperation {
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

const NONE = new Set<string>();

describe("nextUpByWorkCenter", () => {
  it("breaks a priority tie by a batch's smallest member id, whatever order the rows arrive in", () => {
    const single = queued({ id: "op_b", jobReadableId: "J000020" });
    const batch = [
      queued({ id: "op_c", jobOperationBatchId: "b1", batchReadableId: "B1" }),
      queued({ id: "op_a", jobOperationBatchId: "b1", batchReadableId: "B1" })
    ];
    const expected = new Map([
      [PCB_LAB, { operationIds: ["op_c", "op_a"], label: "B1" }]
    ]);
    expect(nextUpByWorkCenter([single, ...batch], NONE)).toEqual(expected);
    expect(
      nextUpByWorkCenter([...batch, single].reverse(), NONE).get(PCB_LAB)?.label
    ).toBe("B1");
  });

  it("marks the first Ready card by priority in each work center", () => {
    expect(
      nextUpByWorkCenter(
        [
          queued({ id: "op_15", priority: 2, jobReadableId: "J000015" }),
          queued({ id: "op_14", priority: 1 }),
          queued({
            id: "op_25",
            workCenterId: PAINT_BOOTH,
            priority: 5,
            jobReadableId: "J000015"
          })
        ],
        NONE
      )
    ).toEqual(
      new Map([
        [PCB_LAB, { operationIds: ["op_14"], label: "J000014" }],
        [PAINT_BOOTH, { operationIds: ["op_25"], label: "J000015" }]
      ])
    );
  });

  it("passes over a card that is not Ready or already has time on it", () => {
    expect(
      nextUpByWorkCenter(
        [
          queued({ id: "op_1", priority: 1, operationStatus: "In Progress" }),
          queued({ id: "op_2", priority: 2 }),
          queued({ id: "op_3", priority: 3, jobReadableId: "J000015" })
        ],
        new Set(["op_2"])
      )
    ).toEqual(
      new Map([[PCB_LAB, { operationIds: ["op_3"], label: "J000015" }]])
    );
  });

  it("counts a batch as one card at its most urgent member's priority", () => {
    const batch = { jobOperationBatchId: "bat_3", batchReadableId: "B000003" };
    expect(
      nextUpByWorkCenter(
        [
          queued({ id: "op_b1", priority: 5, ...batch }),
          queued({ id: "op_x", priority: 2, jobReadableId: "J000015" }),
          queued({ id: "op_b2", priority: 1, ...batch })
        ],
        NONE
      )
    ).toEqual(
      new Map([
        [PCB_LAB, { operationIds: ["op_b1", "op_b2"], label: "B000003" }]
      ])
    );
  });

  it("passes over a batch while any member is not Ready or has time", () => {
    const waiting = {
      jobOperationBatchId: "bat_3",
      batchReadableId: "B000003"
    };
    const started = {
      jobOperationBatchId: "bat_4",
      batchReadableId: "B000004"
    };
    expect(
      nextUpByWorkCenter(
        [
          queued({ id: "op_a1", priority: 1, ...waiting }),
          queued({
            id: "op_a2",
            priority: 1,
            operationStatus: "Waiting",
            ...waiting
          }),
          queued({ id: "op_b1", priority: 2, ...started }),
          queued({ id: "op_b2", priority: 2, ...started }),
          queued({ id: "op_x", priority: 3, jobReadableId: "J000015" })
        ],
        new Set(["op_b2"])
      )
    ).toEqual(
      new Map([[PCB_LAB, { operationIds: ["op_x"], label: "J000015" }]])
    );
  });

  it("has no next job on a work center with no Ready card without time", () => {
    expect(
      nextUpByWorkCenter(
        [
          queued({ id: "op_1", operationStatus: "Paused" }),
          queued({ id: "op_2" })
        ],
        new Set(["op_2"])
      )
    ).toEqual(new Map());
  });
});

describe("nextJobAllows", () => {
  const next: NextUp = { operationIds: ["op_14", "op_16"], label: "B000003" };

  it.each<[string, NextUp | undefined, string, boolean]>([
    ["the next operation", next, "op_14", false],
    ["a member of the next batch", next, "op_16", false],
    ["an operation with time on it", next, "op_15", true],
    [
      "any operation when the work center has no next job",
      undefined,
      "op_15",
      false
    ]
  ])("allows %s", (_title, nextUp, operationId, hasTime) => {
    expect(nextJobAllows(nextUp, operationId, hasTime)).toBe(true);
  });

  it("refuses another operation without time on it", () => {
    expect(nextJobAllows(next, "op_15", false)).toBe(false);
  });
});

// The gate's reads, the setting and a user who may set priorities are in the
// database tests (tests/integration/mes/next-job-gate.test.ts).

describe("nextJobExempt", () => {
  const ready = { status: "Ready" };

  it.each(["Done", "Canceled"])("never holds a %s operation", (status) => {
    expect(nextJobExempt({ operation: { status }, hasTime: false })).toBe(true);
  });

  it("never holds an operation with time on it", () => {
    expect(nextJobExempt({ operation: ready, hasTime: true })).toBe(true);
  });

  it("never holds a batch member once its batch has time on it", () => {
    expect(
      nextJobExempt({ operation: ready, hasTime: false, batchHasTime: true })
    ).toBe(true);
  });

  it("holds a Ready operation with no time to the queue", () => {
    expect(nextJobExempt({ operation: ready, hasTime: false })).toBe(false);
  });
});

describe("nextJobBlockOf", () => {
  const block = (queue: QueueOperation[], jobOperationId = "op_15") =>
    nextJobBlockOf({
      queue,
      started: NONE,
      workCenterId: PCB_LAB,
      workCenterName: "PCB Lab",
      jobOperationId
    });
  const queue = [
    queued({ id: "op_14", priority: 1 }),
    queued({
      id: "op_15",
      jobId: "job_15",
      priority: 2,
      jobReadableId: "J000015"
    })
  ];

  it("blocks an operation that is not its work center's next job, naming it and the work center", () => {
    expect(block(queue)).toEqual({
      nextJob: "J000014",
      workCenterName: "PCB Lab",
      jobIds: ["job_14"],
      batchIds: []
    });
  });

  it("allows the work center's next job", () => {
    expect(block(queue, "op_14")).toBeNull();
  });

  it("names every job and the batch when the next card is a batch", () => {
    const member = (id: string, jobId: string) =>
      queued({
        id,
        jobId,
        priority: 1,
        jobOperationBatchId: "bat_7",
        batchReadableId: "B000007"
      });
    expect(
      block([
        member("op_12", "job_12"),
        member("op_13", "job_13"),
        queued({ id: "op_15", jobId: "job_15", priority: 2 })
      ])
    ).toEqual({
      nextJob: "B000007",
      workCenterName: "PCB Lab",
      jobIds: ["job_12", "job_13"],
      batchIds: ["bat_7"]
    });
  });
});
