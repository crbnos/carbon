// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRilletFieldTarget, parseRilletFieldTarget } from "../provider";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

// Verified v4 surface (spec changelog 2026-08-04): GET /fields returns
// { fields: [{ id, name, values: [{ id, name, deactivated }], settings,
// updated_at }] }; POST /fields/{id}/values { name } upserts by name and
// returns the FULL Field including the value's uuid.

describe("Rillet field targets", () => {
  it("builds and parses field:<fieldId> targets", () => {
    expect(buildRilletFieldTarget("f1")).toBe("field:f1");
    expect(parseRilletFieldTarget("field:f1")).toBe("f1");
    expect(parseRilletFieldTarget("class")).toBeNull();
    expect(parseRilletFieldTarget("field:")).toBeNull();
  });
});
