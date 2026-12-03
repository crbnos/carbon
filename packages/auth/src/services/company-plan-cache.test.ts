// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { planIdFromCache, planRead } from "./company.server";

describe("planIdFromCache", () => {
  it("returns a cached plan id", () => {
    expect(planIdFromCache("PARTNER-300")).toBe("PARTNER-300");
  });

  // Companies with no plan row were re-read from the database on every request.
  it("treats an empty string as a cached missing row, not a miss", () => {
    expect(planIdFromCache("")).toBeNull();
  });

  it("treats an unset key, or Redis being down, as a miss", () => {
    expect(planIdFromCache(null)).toBeUndefined();
  });
});

describe("planRead", () => {
  it("reads the plan, and a company with no row has none", () => {
    expect(planRead({ data: { planId: "BUSINESS" }, error: null })).toEqual({
      ok: true,
      planId: "BUSINESS"
    });
    expect(planRead({ data: null, error: null })).toEqual({
      ok: true,
      planId: null
    });
  });

  // "No plan" would gate the company; a failed read must say it failed.
  it("says the read failed", () => {
    expect(planRead({ data: null, error: { message: "down" } })).toEqual({
      ok: false
    });
  });
});
