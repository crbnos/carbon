// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The floor rule: whether an operation is released to the shop floor.

import { describe, expect, it } from "vitest";
import { floorRule } from "./floor";

describe("floorRule", () => {
  it.each([undefined, null])(
    "refuses a batched operation whose batch status is %s (not read)",
    (batchStatus) => {
      expect(
        floorRule({
          jobOperationBatchId: "bat_1",
          batchStatus,
          jobStatus: "Ready"
        })
      ).not.toBeNull();
    }
  );

  it("refuses a batched operation whose batch is Planned", () => {
    expect(
      floorRule({ jobOperationBatchId: "bat_1", batchStatus: "Planned" })
    ).not.toBeNull();
  });

  it.each(["Active", "Completing"])(
    "allows a batched operation whose batch is %s, whatever its job",
    (batchStatus) => {
      expect(
        floorRule({
          jobOperationBatchId: "bat_1",
          batchStatus,
          jobStatus: "Draft"
        })
      ).toBeNull();
    }
  );

  it("refuses an unbatched operation on an unreleased job", () => {
    expect(
      floorRule({ jobOperationBatchId: null, jobStatus: "Planned" })
    ).not.toBeNull();
  });
});
