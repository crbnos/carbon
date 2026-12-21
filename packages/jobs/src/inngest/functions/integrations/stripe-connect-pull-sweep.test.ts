// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Unit tests for the pull sweep's cursor arithmetic. These two functions are
// pure and import-light on purpose so the regression this plan fixes — the
// cursor advancing on `paid_at` while the Stripe query filters on `created` —
// is directly testable without booting Inngest, Stripe, or a database.
import { describe, expect, it } from "vitest";
import {
  nextPullCursor,
  pullWindowStart
} from "./stripe-connect-pull-sweep-cursor";

const DAY = 60 * 60 * 24;

describe("pullWindowStart", () => {
  it("floors at 0 instead of going negative for an early cursor", () => {
    expect(pullWindowStart(100)).toBe(0);
  });
});

describe("nextPullCursor", () => {
  it("advances to the latest created timestamp + 1 seen this run", () => {
    const since = 1_000_000;
    const latestCreated = since + 5 * DAY;
    expect(nextPullCursor(latestCreated, since, false)).toBe(latestCreated + 1);
  });

  it("holds the cursor when any invoice in the batch errored, even if others succeeded", () => {
    const since = 1_000_000;
    const latestCreated = since + 5 * DAY;
    expect(nextPullCursor(latestCreated, since, true)).toBeNull();
  });
});
