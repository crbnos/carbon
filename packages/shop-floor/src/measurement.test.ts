// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { measurementInRange } from "./measurement";

describe("measurementInRange", () => {
  it("passes a value equal to either limit", () => {
    expect(measurementInRange(10, { minValue: 10, maxValue: 20 })).toBe(true);
    expect(measurementInRange(20, { minValue: 10, maxValue: 20 })).toBe(true);
  });

  it("fails a value below the minimum or above the maximum", () => {
    expect(measurementInRange(9.99, { minValue: 10, maxValue: 20 })).toBe(
      false
    );
    expect(measurementInRange(20.01, { minValue: 10, maxValue: 20 })).toBe(
      false
    );
  });

  it("bounds only by the limits that are set", () => {
    expect(measurementInRange(-5, { minValue: null, maxValue: 0 })).toBe(true);
    expect(measurementInRange(1, { minValue: null, maxValue: 0 })).toBe(false);
    expect(measurementInRange(1e9, { minValue: 0, maxValue: undefined })).toBe(
      true
    );
    expect(measurementInRange(-1, { minValue: 0, maxValue: null })).toBe(false);
    expect(measurementInRange(42, { minValue: null, maxValue: null })).toBe(
      true
    );
  });

  it("treats a limit of zero as a limit", () => {
    expect(measurementInRange(-0.1, { minValue: 0, maxValue: null })).toBe(
      false
    );
  });
});
