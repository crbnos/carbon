// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { priorMonthEnd } from "./revenue-recognition-proposal";

describe("priorMonthEnd", () => {
  it("returns a 28-day February from mid-March", () => {
    expect(priorMonthEnd("2026-03-15")).toBe("2026-02-28");
  });
});
