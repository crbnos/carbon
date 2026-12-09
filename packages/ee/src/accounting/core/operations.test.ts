// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { accountingSyncOperationStatus } from "@carbon/database/lifecycle";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SYNC_OPERATION_ALLOWED_TRANSITIONS,
  SyncOperationStatusSchema
} from "./models";
import {
  countedAttempts,
  getClaimEntityTypeExclusion,
  getClaimEntityTypeFilterError,
  getSyncOperationsByIds,
  getSyncOperationTransitionError,
  isCooldownTrigger,
  SYNC_OPERATION_COOLDOWN_MS,
  shouldSkipForCooldown,
  updateOperationMetadata,
  planSyncOperationRetry
} from "./operations";
import type { SyncOperationStatus, SyncOperationTrigger } from "./types";

const ALL_STATUSES = SyncOperationStatusSchema.options;

describe("SYNC_OPERATION_ALLOWED_TRANSITIONS", () => {
  it("every action is a move accountingSyncOperationStatus allows", () => {
    const machine = accountingSyncOperationStatus;
    const refused = machine.states.flatMap((from) =>
      SYNC_OPERATION_ALLOWED_TRANSITIONS[from]
        .filter((to) => !machine.can(from, to))
        .map((to) => `${from} → ${to}`)
    );
    expect(refused).toEqual([]);
  });
});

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

  it("formats a single entity type as a quoted PostgREST list", () => {
    // The daily-consolidation hold: journalEntry rows stay Pending for the
    // consolidation cron instead of being claimed by the drain
    expect(getClaimEntityTypeExclusion(["journalEntry"])).toBe(
      '("journalEntry")'
    );
  });

  it("formats multiple entity types comma-separated", () => {
    expect(getClaimEntityTypeExclusion(["journalEntry", "item"])).toBe(
      '("journalEntry","item")'
    );
  });
});

describe("getClaimEntityTypeFilterError", () => {
  it("allows an include-only claim (daily-consolidation cron)", () => {
    expect(
      getClaimEntityTypeFilterError({ entityTypes: ["journalEntry"] })
    ).toBeNull();
  });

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

// /********************************************************\
// *      Stateless-caller additions (byIds + metadata)     *
// \********************************************************/
// Minimal chainable stub emulating the exact supabase-js chains these two
// functions use (select().eq().in() thenable; update().eq().eq().select()
// .single()). Rows mutate in place so assertions read the "table" back.

function makeOperationTableStub(rows: Array<Record<string, unknown>>) {
  const client = {
    from(table: string) {
      if (table !== "accountingSyncOperation") {
        throw new Error(`unexpected table ${table}`);
      }

      let matched = rows;
      let patch: Record<string, unknown> | null = null;

      const applyPatch = () => {
        if (!patch) return;
        for (const row of matched) Object.assign(row, patch);
        patch = null;
      };

      const builder = {
        select() {
          return builder;
        },
        update(update: Record<string, unknown>) {
          patch = update;
          return builder;
        },
        eq(column: string, value: unknown) {
          matched = matched.filter((row) => row[column] === value);
          return builder;
        },
        in(column: string, values: readonly unknown[]) {
          matched = matched.filter((row) => values.includes(row[column]));
          return builder;
        },
        single() {
          applyPatch();
          return Promise.resolve(
            matched.length === 1
              ? { data: matched[0], error: null }
              : {
                  data: null,
                  error: { message: `expected 1 row, got ${matched.length}` }
                }
          );
        },
        then(
          onfulfilled?: (value: {
            data: Array<Record<string, unknown>>;
            error: null;
          }) => unknown
        ) {
          applyPatch();
          return Promise.resolve({ data: matched, error: null }).then(
            onfulfilled
          );
        }
      };

      return builder;
    }
  };

  return client as unknown as Parameters<typeof getSyncOperationsByIds>[0];
}

describe("getSyncOperationsByIds", () => {
  it("returns only the requested ids scoped to the company", async () => {
    const rows = [
      { id: "op-1", companyId: "company-1", status: "In Flight" },
      { id: "op-2", companyId: "company-1", status: "Pending" },
      { id: "op-1", companyId: "company-2", status: "In Flight" }
    ];

    const result = await getSyncOperationsByIds(makeOperationTableStub(rows), {
      companyId: "company-1",
      ids: ["op-1", "op-3"]
    });

    expect(result.error).toBeNull();
    expect(result.data).toEqual([
      { id: "op-1", companyId: "company-1", status: "In Flight" }
    ]);
  });

  it("short-circuits an empty id list without touching the client", async () => {
    const client = {
      from() {
        throw new Error("should not query for an empty id list");
      }
    } as unknown as Parameters<typeof getSyncOperationsByIds>[0];

    const result = await getSyncOperationsByIds(client, {
      companyId: "company-1",
      ids: []
    });
    expect(result).toEqual({ data: [], error: null });
  });
});

describe("updateOperationMetadata", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces metadata (not merges) and leaves the status untouched", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_796_378_400_000 });
    const rows = [
      {
        id: "op-1",
        companyId: "company-1",
        status: "In Flight",
        attemptCount: 1,
        metadata: { qbdPhase: "query", stale: true },
        updatedAt: null
      }
    ];

    const result = await updateOperationMetadata(makeOperationTableStub(rows), {
      id: "op-1",
      companyId: "company-1",
      attemptCount: 1,
      metadata: { qbdPhase: "mod" }
    });

    expect(result.error).toBeNull();
    expect(rows[0]).toMatchObject({
      status: "In Flight",
      metadata: { qbdPhase: "mod" }
    });
    expect(rows[0]?.metadata).not.toHaveProperty("stale");
    // 1_796_378_400_000 ms is 2026-12-04 10:00 UTC.
    expect(rows[0]?.updatedAt).toBe("2026-12-04T10:00:00.000Z");
  });

  it("writes nothing for an attempt whose operation a later claim took over", async () => {
    const rows = [
      {
        id: "op-1",
        companyId: "company-1",
        status: "In Flight",
        attemptCount: 2,
        metadata: { qbdPhase: "query" },
        updatedAt: null
      }
    ];

    const result = await updateOperationMetadata(makeOperationTableStub(rows), {
      id: "op-1",
      companyId: "company-1",
      attemptCount: 1,
      metadata: { qbdPhase: "add" }
    });

    expect(result).toEqual({ data: null, error: null });
    expect(rows[0]).toMatchObject({
      metadata: { qbdPhase: "query" },
      updatedAt: null
    });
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

  it("leaves a record that is already queued to its queued row", () => {
    expect(
      planSyncOperationRetry({
        selected: [supplier("op_failed", "2026-12-08T19:00:00Z")],
        live: [supplier("op_pending", "2026-12-08T20:00:00Z")]
      })
    ).toEqual({ retry: [], alreadyQueued: ["op_failed"] });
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
