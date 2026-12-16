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
const CURRENT = { start: "2026-01-05T00:00:00Z", end: NOW, now: NOW };
const PREVIOUS = {
  start: "2026-01-04T00:00:00Z",
  end: "2026-01-05T00:00:00Z",
  now: NOW
};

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
        CURRENT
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
        CURRENT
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
        CURRENT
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
        CURRENT
      )
    ).toEqual([]);
  });

  describe("previous period", () => {
    it("leaves out an event still running that started when the period ended", () => {
      expect(
        getWorkCenterUtilization(
          [
            event({
              startTime: "2026-01-04T08:00:00Z",
              endTime: "2026-01-04T10:00:00Z"
            }),
            event({
              workCenterId: "wc_mill",
              startTime: PREVIOUS.end,
              endTime: null
            })
          ],
          workCenters,
          PREVIOUS
        )
      ).toEqual([{ key: "Lathe", value: 2 * HOUR }]);
    });

    it("ends an event still running at the end of the period", () => {
      expect(
        getWorkCenterUtilization(
          [event({ startTime: "2026-01-04T21:00:00Z", endTime: null })],
          workCenters,
          PREVIOUS
        )
      ).toEqual([{ key: "Lathe", value: 3 * HOUR }]);
    });
  });

  // A period counts the part of each event that falls inside it, so an event
  // across an edge splits its time between the two periods.
  it.each([
    {
      name: "a finished event across the start",
      event: {
        startTime: "2026-01-04T22:00:00Z",
        endTime: "2026-01-05T02:00:00Z"
      },
      period: CURRENT,
      expected: [{ key: "Lathe", value: 2 * HOUR }]
    },
    {
      name: "an event still running that started before the period",
      event: { startTime: "2026-01-04T22:00:00Z", endTime: null },
      period: CURRENT,
      expected: [{ key: "Lathe", value: 12 * HOUR }]
    },
    {
      name: "a finished event across the end",
      event: {
        startTime: "2026-01-04T21:00:00Z",
        endTime: "2026-01-05T02:00:00Z"
      },
      period: PREVIOUS,
      expected: [{ key: "Lathe", value: 3 * HOUR }]
    },
    {
      name: "an event stopped after the page asked for the period",
      event: {
        startTime: "2026-01-05T11:00:00Z",
        endTime: "2026-01-05T12:30:00Z"
      },
      period: { ...CURRENT, now: "2026-01-05T13:00:00Z" },
      expected: [{ key: "Lathe", value: HOUR }]
    },
    {
      name: "a finished event across both edges",
      event: {
        startTime: "2026-01-03T12:00:00Z",
        endTime: "2026-01-06T00:00:00Z"
      },
      period: PREVIOUS,
      expected: [{ key: "Lathe", value: 24 * HOUR }]
    },
    {
      name: "an event that ends when the period starts",
      event: {
        startTime: "2026-01-04T22:00:00Z",
        endTime: "2026-01-05T00:00:00Z"
      },
      period: CURRENT,
      expected: []
    },
    {
      name: "a finished event that starts when the period ends",
      event: {
        startTime: "2026-01-05T00:00:00Z",
        endTime: "2026-01-05T02:00:00Z"
      },
      period: PREVIOUS,
      expected: []
    }
  ])(
    "counts only the part inside the period of $name",
    ({ event: times, period, expected }) => {
      expect(
        getWorkCenterUtilization([event(times)], workCenters, period)
      ).toEqual(expected);
    }
  );
});
