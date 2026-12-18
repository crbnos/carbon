// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyProductionEventChange,
  elapsedMs,
  type OperationProgress,
  type ProductionEventRow,
  progressByOperation
} from "./operation-progress";

const START = "2026-12-16T08:00:00.000+00:00";

const running = (
  id = "pe_1",
  employeeId: string | null = "emp_1"
): OperationProgress["openEvents"][number] => ({
  id,
  startTime: START,
  employeeId
});

const row = (
  overrides: Partial<ProductionEventRow> = {}
): ProductionEventRow => ({
  id: "pe_1",
  jobOperationId: "op_1",
  startTime: START,
  endTime: null,
  duration: null,
  employeeId: "emp_1",
  ...overrides
});

const board = (): Record<string, OperationProgress> => ({
  op_1: { completedSeconds: 60, openEvents: [running()] },
  op_2: { completedSeconds: 0, openEvents: [] }
});

describe("progressByOperation", () => {
  it("keys each operation's time by its id, an operation without time included", () => {
    expect(
      progressByOperation([
        {
          id: "op_1",
          completedSeconds: 60,
          openProductionEvents: [running()]
        },
        { id: "op_2", completedSeconds: null, openProductionEvents: null }
      ])
    ).toEqual(board());
  });
});

describe("applyProductionEventChange", () => {
  it("adds a started event to its operation", () => {
    const { progress, resync } = applyProductionEventChange(board(), {
      op: "INSERT",
      ids: ["pe_2"],
      rows: [row({ id: "pe_2", jobOperationId: "op_2" })]
    });
    expect(resync).toBe(false);
    expect(progress.op_2?.openEvents).toEqual([running("pe_2")]);
  });

  it("moves a finished event's seconds into the operation's total", () => {
    const { progress, resync } = applyProductionEventChange(board(), {
      op: "UPDATE",
      ids: ["pe_1"],
      rows: [row({ endTime: "2026-12-16T08:05:00.000+00:00", duration: 300 })]
    });
    expect(resync).toBe(false);
    expect(progress.op_1).toEqual({ completedSeconds: 360, openEvents: [] });
  });

  it("drops a deleted running event", () => {
    const { progress, resync } = applyProductionEventChange(board(), {
      op: "DELETE",
      ids: ["pe_1"],
      rows: []
    });
    expect(resync).toBe(false);
    expect(progress.op_1?.openEvents).toEqual([]);
  });

  it("ignores an event on an operation not on the board", () => {
    const before = board();
    const { progress, resync } = applyProductionEventChange(before, {
      op: "INSERT",
      ids: ["pe_9"],
      rows: [row({ id: "pe_9", jobOperationId: "op_elsewhere" })]
    });
    expect(resync).toBe(false);
    expect(progress).toEqual(before);
  });

  it.each<[string, Parameters<typeof applyProductionEventChange>[1]]>([
    [
      "a finished event entered by hand",
      {
        op: "INSERT",
        ids: ["pe_3"],
        rows: [row({ id: "pe_3", endTime: START, duration: 90 })]
      }
    ],
    [
      "an edit to a finished event",
      {
        op: "UPDATE",
        ids: ["pe_3"],
        rows: [row({ id: "pe_3", endTime: START, duration: 90 })]
      }
    ],
    [
      "a finished event reopened",
      { op: "UPDATE", ids: ["pe_3"], rows: [row({ id: "pe_3" })] }
    ],
    ["a deleted finished event", { op: "DELETE", ids: ["pe_3"], rows: [] }]
  ])("asks for a reload on %s, leaving the progress as it was", (_, change) => {
    const before = board();
    expect(applyProductionEventChange(before, change)).toEqual({
      progress: before,
      resync: true
    });
  });
});

describe("elapsedMs", () => {
  it("adds each running event's time since its start to the finished seconds", () => {
    const now = Date.parse(START) + 30_000;
    expect(
      elapsedMs(
        {
          completedSeconds: 60,
          openEvents: [running("pe_1"), running("pe_2", "emp_2")]
        },
        now
      )
    ).toBe(60_000 + 2 * 30_000);
  });

  it("counts no time for an event that starts in the future", () => {
    expect(
      elapsedMs(
        { completedSeconds: 0, openEvents: [running()] },
        Date.parse(START) - 1
      )
    ).toBe(0);
  });
});
