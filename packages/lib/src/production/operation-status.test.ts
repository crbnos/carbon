// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { operationStatusRefusal } from "./operation-status";
import { JOB_PAUSED_REFUSAL } from "./shop-floor";

const cut = {
  id: "jop_1",
  description: "Cut",
  order: 1,
  status: "Ready"
};

const base = {
  jobStatus: "In Progress",
  stepOrderPolicy: "Block",
  clocked: false,
  unfinishedPredecessors: [cut]
};

describe("operationStatusRefusal", () => {
  // Time on the operation lets a Start resume, never a Done skip ahead.
  it.each([
    ["In Progress", false],
    ["Done", true]
  ] as const)(
    "refuses %s before an unfinished predecessor under Block (time on it: %s)",
    (to, clocked) => {
      expect(operationStatusRefusal({ ...base, to, clocked })).toBe(
        'Finish "Cut" first'
      );
    }
  );

  it.each(["Off", "Warn", null])(
    "allows Done under step order %s",
    (policy) => {
      expect(
        operationStatusRefusal({ ...base, to: "Done", stepOrderPolicy: policy })
      ).toBeNull();
    }
  );

  it("allows In Progress once time is on the operation, as a resume", () => {
    expect(
      operationStatusRefusal({ ...base, to: "In Progress", clocked: true })
    ).toBeNull();
  });

  it("refuses In Progress on a Paused job", () => {
    expect(
      operationStatusRefusal({
        ...base,
        to: "In Progress",
        jobStatus: "Paused",
        unfinishedPredecessors: []
      })
    ).toBe(JOB_PAUSED_REFUSAL);
  });

  it.each(["Todo", "Ready", "Waiting", "Paused", "Canceled"] as const)(
    "does not gate a move to %s",
    (to) => {
      expect(
        operationStatusRefusal({ ...base, to, jobStatus: "Paused" })
      ).toBeNull();
    }
  );
});
