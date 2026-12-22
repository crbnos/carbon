// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  isSerialEntityIncompleteForOperation,
  isSpentUnit
} from "./shop-floor";

describe("isSpentUnit", () => {
  it("a scrapped unit is spent", () => {
    expect(isSpentUnit({ status: "Scrapped" })).toBe(true);
    expect(isSpentUnit({ status: "Scrapped", heldByJob: true })).toBe(true);
  });

  it("a consumed unit is spent, unless a rework job holds it", () => {
    expect(isSpentUnit({ status: "Consumed" })).toBe(true);
    expect(isSpentUnit({ status: "Consumed", heldByJob: true })).toBe(false);
  });
});

describe("isSerialEntityIncompleteForOperation", () => {
  it("a rework job's held unit is open until the operation completes it", () => {
    const unit = {
      status: "Consumed" as const,
      attributes: {},
      heldByJob: true
    };
    expect(isSerialEntityIncompleteForOperation(unit, "jo_1")).toBe(true);
    expect(
      isSerialEntityIncompleteForOperation(
        { ...unit, completedOperationId: "jo_1" },
        "jo_1"
      )
    ).toBe(false);
  });
});
