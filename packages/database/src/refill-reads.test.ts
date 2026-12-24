// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { decideRefill } from "./refill-reads";

const load = {
  transferId: "fill",
  trackedEntityId: "new",
  projectId: null,
  loaded: 16,
  loadedAt: 172800,
  complete: true,
  matchesJob: true,
  picked: 16,
  singleLot: true,
  present: true
};
const previous = {
  ...load,
  transferId: "first",
  trackedEntityId: "old",
  loaded: 10,
  picked: 10,
  loadedAt: 0
};
const balance = {
  trackedEntityId: "old",
  projectId: null,
  remaining: 2,
  opening: 0,
  otherMovements: 0
};

describe("a completed refill of a dedicated bin", () => {
  it.each([
    [172800, 2, 4],
    [129600, 1.5, 5.33333]
  ])(
    "measures daily usage from the previous load after %i seconds",
    (loadedAt, elapsedDays, rate) => {
      expect(
        decideRefill("fill", [{ ...load, loadedAt }, previous], [balance])
      ).toEqual({
        kind: "ready",
        trackedEntityId: "old",
        incomingId: "new",
        projectId: null,
        loaded: 10,
        remaining: 2,
        elapsedDays,
        rate
      });
    }
  );

  it("keeps the measured rate when the previous lot was already empty", () => {
    expect(decideRefill("fill", [load, previous], [])).toMatchObject({
      kind: "ready",
      remaining: 0,
      rate: 5
    });
  });

  it("ignores a first load into an empty bin", () => {
    expect(decideRefill("fill", [load], []).kind).toBe("skip");
  });
  it("ignores a transfer that never filled this bin", () => {
    expect(decideRefill("other", [{ ...load, present: false }], []).kind).toBe(
      "skip"
    );
  });
  it("refuses a delayed event when a later load has arrived", () => {
    expect(decideRefill("first", [load, previous], [balance]).kind).toBe(
      "refuse"
    );
  });
  it("refuses to infer a previous load from unaccounted stock", () => {
    expect(decideRefill("fill", [load], [balance]).kind).toBe("refuse");
  });
  it.each([
    ["two possible lots", [balance, { ...balance, trackedEntityId: "extra" }]],
    ["wrong lot", [{ ...balance, trackedEntityId: "other" }]],
    ["wrong project", [{ ...balance, projectId: "other" }]],
    ["negative residual", [{ ...balance, remaining: -1 }]],
    ["more than loaded", [{ ...balance, remaining: 11 }]],
    ["a top-up of existing stock", [{ ...balance, opening: 1 }]],
    [
      "depletion from a transfer out instead of job use",
      [{ ...balance, otherMovements: 1 }]
    ],
    [
      "an adjustment even when no stock remains",
      [{ ...balance, remaining: 0, otherMovements: 3 }]
    ]
  ] as const)("rejects an inconsistent bin balance (%s)", (_, balances) => {
    expect(decideRefill("fill", [load, previous], balances).kind).toBe(
      "refuse"
    );
  });
  it.each([
    ["a reopened transfer", { complete: false }],
    ["a transfer for a different job", { matchesJob: false }],
    ["a pick that disagrees with the transfer ledger", { picked: 1 }],
    ["a transfer with multiple net lots", { singleLot: false }],
    ["a different stock owner", { projectId: "other" }],
    ["a refill of the same lot", { trackedEntityId: "old" }],
    ["nonpositive elapsed time", { loadedAt: 0 }]
  ] as const)("rejects an invalid incoming load (%s)", (_, change) => {
    expect(
      decideRefill("fill", [{ ...load, ...change }, previous], [balance]).kind
    ).toBe("refuse");
  });
});
