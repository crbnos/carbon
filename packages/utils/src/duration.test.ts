// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { formatClock } from "./duration";

describe("formatClock", () => {
  it("pads hours, minutes and seconds", () => {
    expect(formatClock(0)).toBe("00:00:00");
    expect(formatClock(2_400_999)).toBe("00:40:00");
    expect(formatClock(90_061_000)).toBe("25:01:01");
  });

  it("reads a negative span as zero", () => {
    expect(formatClock(-5)).toBe("00:00:00");
  });
});
