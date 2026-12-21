// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { downtimeRecheckEvents } from "./downtime-rechecks";

type Args = Parameters<typeof downtimeRecheckEvents>[0];
type Dispatch = Args["dispatches"][number];

// A breakdown on the mill, being repaired, due back at noon UTC.
const dispatch = (overrides: Partial<Dispatch> = {}): Dispatch => ({
  id: "md-1",
  workCenterId: "mill",
  plannedEndTime: "2026-12-02T12:00:00+00:00",
  actualEndTime: null,
  status: "In Progress",
  oeeImpact: "Down",
  ...overrides
});

const base = (overrides: Partial<Args> = {}) =>
  downtimeRecheckEvents({
    companyId: "co",
    workCenterId: "mill",
    dispatches: [dispatch()],
    joinedDispatchIds: new Set(),
    ...overrides
  });

describe("downtimeRecheckEvents", () => {
  it("books one work-center change for the instant the planned end passes", () => {
    expect(base()).toEqual([
      {
        id: "downtime-recheck:co:mill:md-1:2026-12-02T12:00:00+00:00",
        name: "carbon/schedule.inputs.changed",
        data: {
          companyId: "co",
          kind: "work-center",
          reason: "Machine still down past its planned end",
          entityId: "mill"
        },
        ts: 1_796_212_800_000 // 2026-12-02T12:00:00Z
      }
    ]);
  });

  it("books nothing once the end is recorded", () => {
    expect(
      base({
        dispatches: [dispatch({ actualEndTime: "2026-12-02T10:00:00+00:00" })]
      })
    ).toEqual([]);
  });
});
