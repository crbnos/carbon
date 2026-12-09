// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getWorkCenterUtilization,
  type UtilizationEvent
} from "~/modules/production/production.utils";

const HOUR = 60 * 60 * 1000;
const NOW = "2026-01-05T12:00:00Z";

const workCenters = [
  { id: "wc_lathe", name: "Lathe" },
  { id: "wc_mill", name: "Mill" }
];

const event = (
  overrides: Partial<UtilizationEvent> = {}
): UtilizationEvent => ({
  startTime: "2026-01-05T08:00:00Z",
  endTime: "2026-01-05T10:00:00Z",
  workCenterId: "wc_lathe",
  ...overrides
});

describe("getWorkCenterUtilization", () => {
  // The headline total sums the rows, so a row with no time drops its hours
  // out of the total.
  it("counts the time of a work center missing from the lookup under its id", () => {
    expect(
      getWorkCenterUtilization(
        [
          event({ workCenterId: "wc_gone" }),
          event({ endTime: "2026-01-05T09:00:00Z" })
        ],
        workCenters,
        NOW
      )
    ).toEqual([
      { key: "wc_gone", value: 2 * HOUR },
      { key: "Lathe", value: HOUR }
    ]);
  });

  it("counts overlapping time at one work center once", () => {
    // 08:00–10:00, 09:00–11:00 and 09:30–10:00 cover 08:00–11:00.
    expect(
      getWorkCenterUtilization(
        [
          event(),
          event({
            startTime: "2026-01-05T09:00:00Z",
            endTime: "2026-01-05T11:00:00Z"
          }),
          event({
            startTime: "2026-01-05T09:30:00Z",
            endTime: "2026-01-05T10:00:00Z"
          })
        ],
        workCenters,
        NOW
      )
    ).toEqual([{ key: "Lathe", value: 3 * HOUR }]);
  });

  it("ends a running event at now and lists the longest work center first", () => {
    expect(
      getWorkCenterUtilization(
        [
          event(),
          event({
            workCenterId: "wc_mill",
            startTime: "2026-01-05T09:00:00Z",
            endTime: null
          })
        ],
        workCenters,
        NOW
      )
    ).toEqual([
      { key: "Mill", value: 3 * HOUR },
      { key: "Lathe", value: 2 * HOUR }
    ]);
  });

  it("leaves out an event with no work center", () => {
    expect(
      getWorkCenterUtilization(
        [event({ workCenterId: null })],
        workCenters,
        NOW
      )
    ).toEqual([]);
  });
});
