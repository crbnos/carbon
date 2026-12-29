// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import { latestDueOccurrence } from "./dispatch";

const at = (value: string) => parseAbsolute(value, "UTC");
const now = at("2026-12-18T06:00:00Z");

describe("latestDueOccurrence", () => {
  it("skips to the last weekly occurrence of a schedule a year behind", () => {
    const latest = latestDueOccurrence(
      at("2025-12-18T00:00:00Z"),
      now,
      "Weekly"
    );
    expect(latest.toAbsoluteString()).toBe("2026-12-17T00:00:00.000Z");
  });

  it("keeps an occurrence that is due when the next is in the future", () => {
    const latest = latestDueOccurrence(
      at("2026-12-01T00:00:00Z"),
      now,
      "Monthly"
    );
    expect(latest.toAbsoluteString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("leaves a future occurrence alone", () => {
    const latest = latestDueOccurrence(
      at("2027-01-01T00:00:00Z"),
      now,
      "Daily"
    );
    expect(latest.toAbsoluteString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("stops on a frequency it cannot advance", () => {
    const latest = latestDueOccurrence(
      at("2025-12-18T00:00:00Z"),
      now,
      "Unknown"
    );
    expect(latest.toAbsoluteString()).toBe("2025-12-18T00:00:00.000Z");
  });
});
