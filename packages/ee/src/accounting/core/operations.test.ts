// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { SyncOperationStatusSchema } from "./models";
import {
  countedAttempts,
  getClaimEntityTypeExclusion,
  getClaimEntityTypeFilterError,
  getSyncOperationTransitionError,
  isCooldownTrigger,
  SYNC_OPERATION_COOLDOWN_MS,
  shouldSkipForCooldown,
  planSyncOperationRetry
} from "./operations";
import type { SyncOperationStatus, SyncOperationTrigger } from "./types";

const ALL_STATUSES = SyncOperationStatusSchema.options;

describe("getSyncOperationTransitionError", () => {
  // Retry (Failed/Warning/Skipped → Pending — Skipped covers both a human
  // opt-out and the drain's machine no-op close), Skip
  // (Failed/Warning/Pending → Skipped), Re-send (Completed/Excluded →
  // Pending — an Excluded journal re-decides against the current policy
  // config)
  const allowed: Array<[SyncOperationStatus, SyncOperationStatus]> = [
    ["Failed", "Pending"],
    ["Warning", "Pending"],
    ["Completed", "Pending"],
    ["Excluded", "Pending"],
    ["Skipped", "Pending"],
    ["Failed", "Skipped"],
    ["Warning", "Skipped"],
    ["Pending", "Skipped"]
  ];

  it("covers every from → to combination exhaustively", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const isAllowed = allowed.some(([f, t]) => f === from && t === to);
        const error = getSyncOperationTransitionError(from, to);

        if (isAllowed) {
          expect(error, `${from} → ${to} should be allowed`).toBeNull();
        } else {
          expect(error, `${from} → ${to} should be rejected`).toBe(
            `invalid transition ${from} → ${to}`
          );
        }
      }
    }
  });
});

describe("shouldSkipForCooldown", () => {
  const now = new Date("2026-07-09T12:00:00.000Z");

  const completedAgo = (ms: number) =>
    new Date(now.getTime() - ms).toISOString();

  it("skips event/webhook re-triggers completed inside the cooldown", () => {
    for (const trigger of ["event", "webhook"] as const) {
      expect(
        shouldSkipForCooldown({
          trigger,
          completedAt: completedAgo(1_000),
          now
        })
      ).toBe(true);
      expect(
        shouldSkipForCooldown({
          trigger,
          completedAt: completedAgo(SYNC_OPERATION_COOLDOWN_MS - 1),
          now
        })
      ).toBe(true);
    }
  });

  it("does not skip once the cooldown has elapsed", () => {
    expect(
      shouldSkipForCooldown({
        trigger: "event",
        completedAt: completedAgo(SYNC_OPERATION_COOLDOWN_MS),
        now
      })
    ).toBe(false);
    expect(
      shouldSkipForCooldown({
        trigger: "webhook",
        completedAt: completedAgo(SYNC_OPERATION_COOLDOWN_MS + 1_000),
        now
      })
    ).toBe(false);
  });

  it("never skips backfill/manual/posting/retry triggers", () => {
    for (const trigger of [
      "backfill",
      "manual",
      "posting",
      "retry"
    ] as SyncOperationTrigger[]) {
      expect(isCooldownTrigger(trigger)).toBe(false);
      expect(
        shouldSkipForCooldown({
          trigger,
          completedAt: completedAgo(1_000),
          now
        })
      ).toBe(false);
    }
  });

  it("does not skip without a completed row or with an invalid timestamp", () => {
    expect(
      shouldSkipForCooldown({ trigger: "event", completedAt: null, now })
    ).toBe(false);
    expect(
      shouldSkipForCooldown({ trigger: "event", completedAt: undefined, now })
    ).toBe(false);
    expect(
      shouldSkipForCooldown({
        trigger: "event",
        completedAt: "not-a-date",
        now
      })
    ).toBe(false);
  });
});

describe("getClaimEntityTypeExclusion", () => {
  it("returns null when there is nothing to exclude", () => {
    expect(getClaimEntityTypeExclusion(undefined)).toBeNull();
    expect(getClaimEntityTypeExclusion([])).toBeNull();
  });

  it("formats multiple entity types comma-separated", () => {
    expect(getClaimEntityTypeExclusion(["journalEntry", "item"])).toBe(
      '("journalEntry","item")'
    );
  });
});

describe("getClaimEntityTypeFilterError", () => {
  it("allows an exclude-only claim (drain holding journalEntry)", () => {
    expect(
      getClaimEntityTypeFilterError({ excludeEntityTypes: ["journalEntry"] })
    ).toBeNull();
  });

  it("allows an unfiltered claim", () => {
    expect(getClaimEntityTypeFilterError({})).toBeNull();
    expect(
      getClaimEntityTypeFilterError({ entityTypes: [], excludeEntityTypes: [] })
    ).toBeNull();
  });

  it("rejects combining the include and exclude filters", () => {
    expect(
      getClaimEntityTypeFilterError({
        entityTypes: ["journalEntry"],
        excludeEntityTypes: ["item"]
      })
    ).toBe(
      "entityTypes and excludeEntityTypes are mutually exclusive claim filters"
    );
  });
});

// A rate limit that lasts is not the operation's failure: its claims do not
// bring it to the attempt cap.
describe("countedAttempts", () => {
  it("leaves out the claims a rate limit stopped", () => {
    expect(
      countedAttempts({ attemptCount: 11, metadata: { rateLimitedClaims: 9 } })
    ).toBe(2);
  });

  it("counts every claim of an operation no rate limit stopped", () => {
    expect(countedAttempts({ attemptCount: 3, metadata: null })).toBe(3);
  });
});

// A record has one live row at most: a retry that queued it twice moved nothing.
describe("planSyncOperationRetry", () => {
  const supplier = (id: string, createdAt: string, entityId = "sup_1") => ({
    id,
    createdAt,
    integration: "xero",
    entityType: "vendor",
    entityId,
    direction: "push-to-accounting" as const
  });

  it("queues the newest of a record's selected rows once", () => {
    expect(
      planSyncOperationRetry({
        selected: [
          supplier("op_old", "2026-12-08T19:00:00Z"),
          supplier("op_new", "2026-12-08T20:00:00Z"),
          supplier("op_other", "2026-12-08T19:30:00Z", "sup_2")
        ],
        live: []
      })
    ).toEqual({ retry: ["op_new", "op_other"], alreadyQueued: ["op_old"] });
  });

  it("leaves a selected row that is itself live to the status update", () => {
    const inFlight = supplier("op_in_flight", "2026-12-08T20:00:00Z");
    expect(
      planSyncOperationRetry({
        selected: [inFlight, supplier("op_failed", "2026-12-08T19:00:00Z")],
        live: [inFlight]
      })
    ).toEqual({ retry: [], alreadyQueued: ["op_failed"] });
  });
});
