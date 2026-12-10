// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { firstSyncInbound, firstSyncOutbound, nextSync } from "./diff";
import type { LinkSync, SyncedField } from "./types";

const fields: SyncedField[] = ["status", "assignee", "dueDate", "description"];

const sync: LinkSync = {
  values: {
    status: { carbon: "In Progress", remote: "started" },
    assignee: { carbon: "u1", remote: "a@x.com" },
    dueDate: { carbon: null, remote: null },
    description: { carbon: "h1", remote: "m1" }
  },
  refused: null
};

describe("nextSync", () => {
  it("keeps the refusal unless one is given, and null clears it", () => {
    const refused = { at: "t", fields: ["status"], reason: "locked" };
    const withRefusal = nextSync(sync, {}, refused);
    expect(withRefusal.refused).toEqual(refused);
    expect(nextSync(withRefusal, {}).refused).toEqual(refused);
    expect(nextSync(withRefusal, {}, null).refused).toBeNull();
  });
});

describe("the first sync", () => {
  it("pushes only the fields Carbon has a value for", () => {
    expect(
      firstSyncOutbound(fields, {
        status: "Pending",
        assignee: null,
        dueDate: null,
        description: null
      })
    ).toEqual(["status"]);
  });

  it("takes the issue's values, but no empty one and not over Carbon's description", () => {
    expect(
      firstSyncInbound(
        fields,
        {
          status: "started",
          assignee: null,
          dueDate: "2026-11-01",
          description: "m"
        },
        { description: "h" }
      )
    ).toEqual(["status", "dueDate"]);
    expect(
      firstSyncInbound(
        fields,
        { status: "started", description: "m" },
        { description: null }
      )
    ).toEqual(["status", "description"]);
  });
});
