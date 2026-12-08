// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { behindTarget } from "./targetStatus";

// The operator sees "Behind target" when the schedule projects the operation
// to finish after the date it is needed by.
describe("behindTarget", () => {
  it("is on target when no completion is projected", () => {
    expect(
      behindTarget({
        projectedCompletionAt: null,
        operationDueDate: "2026-12-08"
      })
    ).toEqual({
      projectedCompletionDate: null,
      daysBehindTarget: 0,
      isBehindTarget: false
    });
  });

  it("is on target when the projection lands on the need-by date", () => {
    expect(
      behindTarget({
        projectedCompletionAt: "2026-12-08T15:30:00+00:00",
        operationDueDate: "2026-12-08"
      })
    ).toEqual({
      projectedCompletionDate: "2026-12-08",
      daysBehindTarget: 0,
      isBehindTarget: false
    });
  });

  it("is 3 days behind when the projection lands 3 days after the need-by date", () => {
    expect(
      behindTarget({
        projectedCompletionAt: "2026-12-11T09:00:00+00:00",
        operationDueDate: "2026-12-08"
      })
    ).toEqual({
      projectedCompletionDate: "2026-12-11",
      daysBehindTarget: 3,
      isBehindTarget: true
    });
  });
});
