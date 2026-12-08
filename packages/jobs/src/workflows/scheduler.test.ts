// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { type DueWorkflow, planClaims, planWakeAt } from "./scheduler";

describe("planWakeAt", () => {
  const at = (time: string) => new Date(`2026-08-01T${time}Z`);

  it.each([
    ["at the next run", "10:01:30", false, "10:01:30"],
    [
      "ten minutes on, when the next run is further",
      "15:00:00",
      false,
      "10:10:00"
    ],
    ["ten minutes on, with no run ahead", null, false, "10:10:00"],
    [
      "half a minute after an overflow, whatever is next",
      "10:00:01",
      true,
      "10:00:30"
    ],
    ["never before a second has passed", "09:59:59", false, "10:00:01"]
  ] as const)("wakes %s", (_, earliestFuture, overflow, wake) => {
    expect(
      new Date(
        planWakeAt({
          now: at("10:00:00"),
          earliestFuture: earliestFuture && at(earliestFuture),
          overflow
        })
      )
    ).toEqual(at(wake));
  });
});

describe("planClaims", () => {
  const now = new Date("2026-08-01T10:00:00Z");

  const dueRow = (id: string, nodes: unknown): DueWorkflow => ({
    id,
    companyId: "cmp_1",
    ownerId: "usr_1",
    publishedVersionId: "wfv_1",
    nextRunAt: new Date("2026-08-01T09:00:00Z"),
    nodes
  });

  const scheduledNodes = [
    {
      id: "trigger",
      name: "trigger",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: {
        events: [],
        schedule: { freq: "Daily", hour: 9, minute: 0, tz: "UTC" }
      }
    }
  ];

  const eventNodes = [
    {
      id: "trigger",
      name: "trigger",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { events: ["purchaseOrder.status.changed"] }
    }
  ];

  it("re-books a scheduled workflow from now, not from its due time", () => {
    const { claims, unscheduled } = planClaims(
      [dueRow("wf_1", scheduledNodes)],
      now
    );
    expect(unscheduled).toEqual([]);
    // Due 08-01 09:00 and now 10:00: tomorrow's slot, not today's missed one,
    // so a long outage cannot queue a cascade of catch-ups. The minutes are
    // the workflow's spread offset.
    expect(claims).toHaveLength(1);
    expect(claims[0]?.recomputed).toMatch(/^2026-08-02T09:/);
  });

  it("clears a workflow whose promoted version is no longer scheduled", () => {
    const { claims, unscheduled } = planClaims(
      [dueRow("wf_2", eventNodes)],
      now
    );
    expect(claims).toEqual([]);
    expect(unscheduled.map((row) => row.id)).toEqual(["wf_2"]);
  });

  it("keeps both kinds apart in one wake", () => {
    const { claims, unscheduled } = planClaims(
      [dueRow("wf_1", scheduledNodes), dueRow("wf_2", eventNodes)],
      now
    );
    expect(claims.map((claim) => claim.row.id)).toEqual(["wf_1"]);
    expect(unscheduled.map((row) => row.id)).toEqual(["wf_2"]);
  });
});
