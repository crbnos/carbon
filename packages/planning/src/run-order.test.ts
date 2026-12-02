// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { newestRunSaves } from "./run-order.ts";

describe("newestRunSaves", () => {
  const start = "2026-11-25T10:00:00.000002Z";

  it("skips the save when a run that started later has saved", () => {
    expect(newestRunSaves(start, "2026-11-25T10:00:00.000003Z")).toBe(false);
  });

  it("saves when the last saved run started earlier", () => {
    expect(newestRunSaves(start, "2026-11-25T10:00:00.000001Z")).toBe(true);
  });

  it("saves when no run has saved yet", () => {
    expect(newestRunSaves(start, null)).toBe(true);
  });
});
