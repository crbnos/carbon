// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { machineTimeRefusal } from "./assignable";

describe("machineTimeRefusal", () => {
  // A paused job is on hold: a sensor's running time goes to the review queue.
  it.each([
    { operation: "In Progress", job: "In Progress", refusal: null },
    { operation: "Done", job: "In Progress", refusal: "Done" },
    { operation: "Canceled", job: "In Progress", refusal: "Canceled" },
    { operation: "In Progress", job: "Completed", refusal: "Locked" },
    { operation: "In Progress", job: "Paused", refusal: "Paused" }
  ])(
    "refuses machine time on a $operation operation of a $job job with $refusal",
    ({ operation, job, refusal }) => {
      expect(machineTimeRefusal(operation, job)).toBe(refusal);
    }
  );
});
