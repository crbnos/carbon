// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { normalizePostalCode } from "./address";

describe("normalizePostalCode", () => {
  it("keeps the first 5 digits of a US code", () => {
    expect(normalizePostalCode("US", "94103")).toBe("94103");
    expect(normalizePostalCode("us", " 94103-1234 ")).toBe("94103");
    expect(normalizePostalCode("US", "941031234")).toBe("94103");
  });

  it("upper-cases any other code and drops its spaces", () => {
    expect(normalizePostalCode("CA", "k1a 0b1")).toBe("K1A0B1");
    expect(normalizePostalCode("GB", " sw1a  1aa ")).toBe("SW1A1AA");
    expect(normalizePostalCode("DE", "10115")).toBe("10115");
  });

  it("returns an empty string when there is no code", () => {
    expect(normalizePostalCode("US", "")).toBe("");
    expect(normalizePostalCode("US", null)).toBe("");
    expect(normalizePostalCode(null, " ")).toBe("");
  });
});
