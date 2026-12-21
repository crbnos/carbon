// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  deriveWorkflowSubscriptions,
  deriveWorkflowTriggerRows,
  findTriggerSchedule
} from "./sync";

function triggerNode(
  events: string[],
  origin: "Person" | "Automation" | "Both" = "Both",
  id = "t1"
) {
  return {
    id,
    name: id,
    position: { x: 0, y: 0 },
    type: "trigger",
    data: { events, origin }
  };
}

describe("deriveWorkflowTriggerRows", () => {
  it("keeps the first node's origin for a duplicated event id", () => {
    const rows = deriveWorkflowTriggerRows([
      triggerNode(["purchaseOrder.status.changed"], "Person", "t1"),
      triggerNode(["purchaseOrder.status.changed"], "Automation", "t2")
    ]);

    expect(rows).toEqual([
      { eventId: "purchaseOrder.status.changed", origin: "Person" }
    ]);
  });

  it("ignores non-trigger nodes", () => {
    const rows = deriveWorkflowTriggerRows([
      {
        id: "a1",
        name: "a1",
        position: { x: 0, y: 0 },
        type: "action",
        data: { action: "send-email", inputs: {} }
      },
      triggerNode(["purchaseOrder.created"])
    ]);

    expect(rows).toEqual([
      { eventId: "purchaseOrder.created", origin: "Both" }
    ]);
  });

  it("throws on malformed nodes", () => {
    expect(() => deriveWorkflowTriggerRows([{ type: "nope" }])).toThrow(
      /failed to parse/
    );
  });
});

describe("findTriggerSchedule", () => {
  it("returns the schedule from a scheduled trigger node", () => {
    const nodes = [
      {
        id: "t1",
        name: "t1",
        position: { x: 0, y: 0 },
        type: "trigger",
        data: {
          events: [],
          origin: "Person",
          schedule: {
            freq: "Daily",
            hour: 9,
            minute: 0,
            tz: "America/New_York"
          }
        }
      }
    ];
    expect(findTriggerSchedule(nodes)).toEqual({
      freq: "Daily",
      hour: 9,
      minute: 0,
      tz: "America/New_York"
    });
  });

  it("returns null for an event-only trigger node", () => {
    expect(
      findTriggerSchedule([triggerNode(["purchaseOrder.created"])])
    ).toBeNull();
  });

  it("throws on unparseable nodes", () => {
    expect(() => findTriggerSchedule("not-an-array")).toThrow(
      /failed to parse/
    );
  });
});

describe("deriveWorkflowSubscriptions", () => {
  it("unions the operations one table needs", () => {
    expect(
      deriveWorkflowSubscriptions([
        "purchaseOrder.status.changed",
        "purchaseOrder.created"
      ])
    ).toEqual([{ table: "purchaseOrder", operations: ["INSERT", "UPDATE"] }]);
  });
});

describe("deriveWorkflowSubscriptions with custom-field triggers", () => {
  it("ignores an id no catalog entry resolves", () => {
    expect(
      deriveWorkflowSubscriptions(["item.customFields.cf_1.changed"])
    ).toEqual([]);
  });
});
