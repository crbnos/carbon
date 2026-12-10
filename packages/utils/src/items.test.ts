// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { distinctItemText } from "./items";

describe("distinctItemText", () => {
  it("keeps a name that differs from the readable id", () => {
    expect(distinctItemText("BRG-608", "Ball Bearing 608")).toBe(
      "Ball Bearing 608"
    );
  });

  it("ignores surrounding whitespace when comparing", () => {
    expect(distinctItemText("Calibration ", " Calibration")).toBeUndefined();
  });

  it("drops empty secondary text", () => {
    expect(distinctItemText("BRG-608", "")).toBeUndefined();
    expect(distinctItemText("BRG-608", null)).toBeUndefined();
    expect(distinctItemText("BRG-608", "  ")).toBeUndefined();
  });
});
