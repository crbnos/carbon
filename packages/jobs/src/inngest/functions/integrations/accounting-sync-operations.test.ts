// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  RatelimitError,
  resolvePostingSyncSettings,
  resolveSyncConfig
} from "@carbon/ee/accounting";
import { asCarbonOwnedSettings } from "@carbon/ee/sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RetryAfterError } from "inngest";
import { describe, expect, it } from "vitest";
import {
  getAdvancedPullCursor,
  getJournalPostingDecision,
  getNettedPositiveCents,
  getPositiveCents,
  getPullCursorDecision,
  getPullIdempotencyScope,
  getSweepFloorDate,
  getSyncOperationCloseDecision,
  getSyncOperationFailureRecord,
  getSyncOperationIdempotencyKey,
  getUtcDateString,
  isClaimableConsolidationOperation,
  isJournalEntryPostingEnabled,
  type JournalPostingEventInput,
  MAX_RECONCILIATION_DRIFT_ENTRIES,
  mergePostingSyncReconciliation,
  mergePullCursor,
  partitionConsolidationOperations,
  planJournalPostingOperation,
  shouldEnqueueMissingDocument,
  toInngestRetry,
  toIsoDateString
} from "./accounting-sync-operations";

// ── Rate limits ─────────────────────────────────────────────────────────────

describe("toInngestRetry", () => {
  const rateLimit = (retryAfterSeconds: number) =>
    new RatelimitError("Rate limit exceeded", { retryAfterSeconds });

  it("asks Inngest to wait the provider's Retry-After", () => {
    const limited = rateLimit(60);
    const retry = toInngestRetry(limited);

    expect(retry).toBeInstanceOf(RetryAfterError);
    // Inngest keeps the wait in whole seconds.
    expect((retry as RetryAfterError).retryAfter).toBe("60");
    expect((retry as RetryAfterError).cause).toBe(limited);
  });

  it("passes any other error through unchanged", () => {
    const error = new Error("Account code is not valid");
    expect(toInngestRetry(error)).toBe(error);
  });
});

// ── Journal posting transition detection ────────────────────────────────────
// The event-system envelope carries the FULL old and new rows for UPDATEs
// (row_to_json in dispatch_event_batch), so a posting transition is
// old.status ≠ new.status landing on Posted/Reversed — never "any UPDATE
// that touches a Posted journal".

function journalEvent(
  overrides: Partial<JournalPostingEventInput>
): JournalPostingEventInput {
  return {
    operation: "UPDATE",
    recordId: "je_1",
    new: { id: "je_1", status: "Posted" },
    old: { id: "je_1", status: "Draft" },
    ...overrides
  };
}

describe("getJournalPostingDecision", () => {
  it("enqueues a push when status transitions to Posted", () => {
    const decision = getJournalPostingDecision(journalEvent({}));
    expect(decision).toEqual({
      action: "enqueue",
      entityId: "je_1",
      reversal: false
    });
  });

  it("enqueues an INSERT born Posted — the post-* server functions insert journals already Posted", () => {
    const decision = getJournalPostingDecision(
      journalEvent({
        operation: "INSERT",
        new: { id: "je_1", status: "Posted", reversalOfId: null },
        old: null
      })
    );
    expect(decision).toEqual({
      action: "enqueue",
      entityId: "je_1",
      reversal: false
    });
  });

  it("skips reversal INSERTs (reversalOfId set) — the original's Reversed transition carries the push", () => {
    const decision = getJournalPostingDecision(
      journalEvent({
        operation: "INSERT",
        new: { id: "je_2", status: "Posted", reversalOfId: "je_1" },
        old: null
      })
    );
    expect(decision.action).toBe("skip");
    if (decision.action === "skip") {
      expect(decision.reason).toContain("reversalOfId");
    }
  });

  it("skips DELETEs", () => {
    const decision = getJournalPostingDecision(
      journalEvent({
        operation: "DELETE",
        new: null,
        old: { id: "je_1", status: "Posted" }
      })
    );
    expect(decision.action).toBe("skip");
  });

  it("skips transitions to a non-posting status", () => {
    const decision = getJournalPostingDecision(
      journalEvent({
        new: { id: "je_1", status: "Draft" },
        old: { id: "je_1", status: "Posted" }
      })
    );
    expect(decision.action).toBe("skip");
    if (decision.action === "skip") {
      expect(decision.reason).toContain("'Draft'");
    }
  });

  it("skips UPDATEs whose envelope is missing the old or new status", () => {
    const missingNew = getJournalPostingDecision(
      journalEvent({ new: { id: "je_1" } })
    );
    expect(missingNew.action).toBe("skip");

    const missingOld = getJournalPostingDecision(
      journalEvent({ old: { id: "je_1" } })
    );
    expect(missingOld.action).toBe("skip");
  });
});

describe("isJournalEntryPostingEnabled", () => {
  it("honors a stored explicit disable at this seam (legacy escape hatch — the provider configs force it back on for the syncers)", () => {
    expect(
      isJournalEntryPostingEnabled({
        syncConfig: { entities: { journalEntry: { enabled: false } } }
      })
    ).toBe(false);
  });
});

// ── Structured failure fidelity ──────────────────────────────────────────────
// Journal pre-flight failures surface on SyncResult.error as a structured
// envelope; the drain must record errorCode + Warning/Failed and keep the
// envelope metadata. Everything else keeps the flattened-string behavior.

describe("getSyncOperationFailureRecord", () => {
  const operation = { metadata: { reversal: true } };

  it("reports a missing sync result", () => {
    expect(getSyncOperationFailureRecord(operation, undefined)).toEqual({
      errorMessage: "No sync result returned for entity"
    });
  });

  it("keeps errorCode, warning flag and metadata for a structured journal failure", () => {
    const record = getSyncOperationFailureRecord(operation, {
      error: {
        errorCode: "UNMAPPED_ACCOUNTS",
        message: "2 account(s) have no provider account mapping",
        warning: true,
        metadata: { unmappedAccountIds: ["acc_1", "acc_2"] }
      }
    });

    expect(record).toEqual({
      errorCode: "UNMAPPED_ACCOUNTS",
      errorMessage: "2 account(s) have no provider account mapping",
      warning: true,
      // The failure metadata merges OVER the operation's existing metadata
      // so enqueue-time keys (reversal) survive the failure
      metadata: { reversal: true, unmappedAccountIds: ["acc_1", "acc_2"] }
    });
  });

  it("marks hard failures (warning: false) as Failed, not Warning", () => {
    const record = getSyncOperationFailureRecord(operation, {
      error: {
        errorCode: "UNBALANCED_JOURNAL",
        message: "Journal JE-1 does not balance",
        warning: false
      }
    });

    expect(record.warning).toBe(false);
    expect(record.errorCode).toBe("UNBALANCED_JOURNAL");
    // No envelope metadata → the operation's stored metadata is untouched
    expect(record.metadata).toBeUndefined();
  });
});

// ── Daily-consolidation decisions (Task 12) ──────────────────────────────────

describe("toIsoDateString", () => {
  it("passes through ISO date strings and trims timestamps", () => {
    expect(toIsoDateString("2026-07-08")).toBe("2026-07-08");
    expect(toIsoDateString("2026-07-08T14:00:00.000Z")).toBe("2026-07-08");
  });

  it("converts Date objects (driver-dependent date parsing) to UTC dates", () => {
    expect(toIsoDateString(new Date("2026-07-08T00:00:00.000Z"))).toBe(
      "2026-07-08"
    );
  });

  it("returns null for garbage", () => {
    expect(toIsoDateString(null)).toBeNull();
    expect(toIsoDateString(undefined)).toBeNull();
    expect(toIsoDateString(123)).toBeNull();
    expect(toIsoDateString("short")).toBeNull();
    expect(toIsoDateString(new Date("not a date"))).toBeNull();
  });
});

describe("getUtcDateString", () => {
  it("formats the UTC calendar date", () => {
    expect(getUtcDateString(new Date("2026-07-09T01:59:00.000Z"))).toBe(
      "2026-07-09"
    );
    // 23:30 UTC is still the same UTC day regardless of local offsets
    expect(getUtcDateString(new Date("2026-07-08T23:30:00.000Z"))).toBe(
      "2026-07-08"
    );
  });
});

describe("isClaimableConsolidationOperation", () => {
  const now = new Date("2026-07-09T02:00:00.000Z");

  it("claims Pending rows", () => {
    expect(
      isClaimableConsolidationOperation(
        { status: "Pending", lastAttemptAt: null },
        now
      )
    ).toBe(true);
  });

  it("claims only STALE In Flight rows (older than the 10 minute window)", () => {
    expect(
      isClaimableConsolidationOperation(
        { status: "In Flight", lastAttemptAt: "2026-07-09T01:55:00.000Z" },
        now
      )
    ).toBe(false);
    expect(
      isClaimableConsolidationOperation(
        { status: "In Flight", lastAttemptAt: "2026-07-09T01:49:59.000Z" },
        now
      )
    ).toBe(true);
    // No lastAttemptAt matches the claim query's `.lt` behavior: not claimable
    expect(
      isClaimableConsolidationOperation(
        { status: "In Flight", lastAttemptAt: null },
        now
      )
    ).toBe(false);
  });

  it("never claims terminal statuses", () => {
    for (const status of [
      "Completed",
      "Failed",
      "Warning",
      "Skipped"
    ] as const) {
      expect(
        isClaimableConsolidationOperation({ status, lastAttemptAt: null }, now)
      ).toBe(false);
    }
  });
});

describe("partitionConsolidationOperations", () => {
  const today = "2026-07-09";
  const integration = "xero";

  const op = (
    id: string,
    entityId: string,
    metadata: Record<string, unknown> | null = null
  ) => ({ id, entityId, metadata });

  const groupIds = (
    partition: ReturnType<typeof partitionConsolidationOperations>,
    batchKey: string
  ) => partition.byGroup.get(batchKey)?.operations.map((o) => o.id);

  it("splits markers, reversals, dated members, held and missing", () => {
    const partition = partitionConsolidationOperations({
      operations: [
        op("op_marker", "daily:xero:2026-07-07"),
        op("op_rev_meta", "j_rev", { reversal: true }),
        op("op_rev_suffix", "j_orig:reversal"),
        op("op_yesterday_a", "j_a"),
        op("op_yesterday_b", "j_b"),
        op("op_older", "j_c"),
        op("op_today", "j_today"),
        op("op_missing", "j_gone")
      ],
      postingDateByJournalId: new Map([
        ["j_rev", "2026-07-01"],
        ["j_orig", "2026-07-01"],
        ["j_a", "2026-07-08"],
        ["j_b", "2026-07-08"],
        ["j_c", "2026-07-05"],
        ["j_today", "2026-07-09"]
      ]),
      today,
      integration,
      consolidatedBatchKeys: new Set()
    });

    expect(partition.markers.map((o) => o.id)).toEqual(["op_marker"]);
    expect(partition.reversals.map((o) => o.id)).toEqual([
      "op_rev_meta",
      "op_rev_suffix"
    ]);
    // Unstamped (legacy) ops group under the sourceType-less legacy key
    expect([...partition.byGroup.keys()].sort()).toEqual([
      "daily:xero:2026-07-05",
      "daily:xero:2026-07-08"
    ]);
    expect(groupIds(partition, "daily:xero:2026-07-08")).toEqual([
      "op_yesterday_a",
      "op_yesterday_b"
    ]);
    expect(groupIds(partition, "daily:xero:2026-07-05")).toEqual(["op_older"]);
    expect(partition.held.map((o) => o.id)).toEqual(["op_today"]);
    expect(partition.missing.map((o) => o.id)).toEqual(["op_missing"]);
    expect(partition.individual).toEqual([]);
  });

  it("groups stamped members per (source type, posting date) batch key", () => {
    const partition = partitionConsolidationOperations({
      operations: [
        op("op_pe_1", "j_1", {
          sourceType: "Production Event",
          granularity: "daily-summary"
        }),
        op("op_pe_2", "j_2", {
          sourceType: "Production Event",
          granularity: "daily-summary"
        }),
        op("op_jc", "j_3", {
          sourceType: "Job Consumption",
          granularity: "daily-summary"
        }),
        op("op_legacy", "j_4")
      ],
      postingDateByJournalId: new Map([
        ["j_1", "2026-07-08"],
        ["j_2", "2026-07-08"],
        ["j_3", "2026-07-08"],
        ["j_4", "2026-07-08"]
      ]),
      today,
      integration,
      consolidatedBatchKeys: new Set()
    });

    expect([...partition.byGroup.keys()].sort()).toEqual([
      "daily:xero:2026-07-08",
      "daily:xero:job-consumption:2026-07-08",
      "daily:xero:production-event:2026-07-08"
    ]);
    expect(
      groupIds(partition, "daily:xero:production-event:2026-07-08")
    ).toEqual(["op_pe_1", "op_pe_2"]);
    expect(
      partition.byGroup.get("daily:xero:production-event:2026-07-08")
        ?.sourceType
    ).toBe("Production Event");
    expect(groupIds(partition, "daily:xero:2026-07-08")).toEqual(["op_legacy"]);
  });

  it("routes individual-granularity ops to the individual path, never consolidating them", () => {
    const partition = partitionConsolidationOperations({
      operations: [
        op("op_individual", "j_ind", {
          sourceType: "Purchase Receipt",
          granularity: "individual"
        })
      ],
      postingDateByJournalId: new Map([["j_ind", "2026-07-08"]]),
      today,
      integration,
      consolidatedBatchKeys: new Set()
    });
    expect(partition.individual.map((o) => o.id)).toEqual(["op_individual"]);
    expect(partition.byGroup.size).toBe(0);
  });

  it("routes members of an already-consolidated batch (marker Completed) to the individual path", () => {
    const partition = partitionConsolidationOperations({
      operations: [op("op_backdated", "j_late"), op("op_normal", "j_new")],
      postingDateByJournalId: new Map([
        ["j_late", "2026-07-01"],
        ["j_new", "2026-07-08"]
      ]),
      today,
      integration,
      consolidatedBatchKeys: new Set(["daily:xero:2026-07-01"])
    });

    expect(partition.individual.map((o) => o.id)).toEqual(["op_backdated"]);
    expect(groupIds(partition, "daily:xero:2026-07-08")).toEqual(["op_normal"]);
  });
});

// ── Reconciliation comparisons (Task 13) ─────────────────────────────────────

describe("getNettedPositiveCents", () => {
  it("differs from the raw debit sum exactly when accounts cancel", () => {
    const lines = [
      { accountId: "acct_a", amount: 50 },
      { accountId: "acct_a", amount: -50 },
      { accountId: "acct_b", amount: 25 },
      { accountId: "acct_c", amount: -25 }
    ];
    expect(getPositiveCents(lines)).toBe(7500);
    expect(getNettedPositiveCents(lines)).toBe(2500);
  });
});

describe("mergePostingSyncReconciliation", () => {
  const report = {
    runAt: "2026-07-13T03:00:00.000Z",
    drift: [
      {
        type: "missing" as const,
        externalId: "mj_1",
        journalId: "j_1",
        amount: 100
      }
    ]
  };

  it("preserves credentials, syncConfig and sibling settings keys", () => {
    const metadata = {
      credentials: { type: "oauth2", accessToken: "secret" },
      syncConfig: { entities: { journalEntry: { enabled: true } } },
      defaultSalesAccountCode: "200",
      settings: {
        other: { keep: true },
        postingSync: {
          enabled: true,
          consolidation: "daily",
          sourceTypes: ["Purchase Receipt"]
        }
      }
    };

    const merged = mergePostingSyncReconciliation(metadata, report);

    expect(merged.credentials).toEqual(metadata.credentials);
    expect(merged.syncConfig).toEqual(metadata.syncConfig);
    expect(merged.defaultSalesAccountCode).toBe("200");
    expect((merged.settings as Record<string, unknown>).other).toEqual({
      keep: true
    });

    const postingSync = (merged.settings as Record<string, any>).postingSync;
    expect(postingSync.enabled).toBe(true);
    expect(postingSync.consolidation).toBe("daily");
    expect(postingSync.sourceTypes).toEqual(["Purchase Receipt"]);
    expect(postingSync.lastReconciliation).toEqual({
      runAt: report.runAt,
      drift: report.drift
    });
  });

  it("builds the settings path from nothing (null metadata)", () => {
    const merged = mergePostingSyncReconciliation(null, report);
    expect(
      (merged.settings as Record<string, any>).postingSync.lastReconciliation
        .runAt
    ).toBe(report.runAt);
  });

  it("caps drift at 100 entries", () => {
    const bigReport = {
      runAt: report.runAt,
      drift: Array.from({ length: 150 }, (_, index) => ({
        type: "missing" as const,
        externalId: `mj_${index}`,
        journalId: `j_${index}`
      }))
    };

    const merged = mergePostingSyncReconciliation({}, bigReport);
    const stored = (merged.settings as Record<string, any>).postingSync
      .lastReconciliation.drift;
    expect(stored).toHaveLength(MAX_RECONCILIATION_DRIFT_ENTRIES);
    expect(stored[0].externalId).toBe("mj_0");
    expect(stored[99].externalId).toBe("mj_99");
  });
});

// ── Pull-sweep cursor decisions ──────────────────────────────────────────────

describe("getPullCursorDecision", () => {
  const now = new Date("2026-07-09T12:00:00.000Z");
  // 29 days before `now` (QBO CDC caps the lookback at 30)
  const clampFloor = "2026-06-10T12:00:00.000Z";
  const maxLookbackDays = 29;

  it("defaults to the integration's updatedAt (connect time) when no cursor is stored", () => {
    expect(
      getPullCursorDecision({
        integrationMetadata: { settings: {} },
        integrationUpdatedAt: "2026-07-01T00:00:00.000Z",
        maxLookbackDays,
        now
      })
    ).toEqual({
      changedSince: "2026-07-01T00:00:00.000Z",
      clamped: false,
      source: "connectTime"
    });
  });

  it("clamps cursors older than a capped provider's window and reports it", () => {
    expect(
      getPullCursorDecision({
        integrationMetadata: {
          settings: { pullCursor: "2026-01-01T00:00:00.000Z" }
        },
        integrationUpdatedAt: null,
        maxLookbackDays,
        now
      })
    ).toEqual({
      changedSince: clampFloor,
      clamped: true,
      source: "cursor"
    });
  });

  it("uncapped fallback is `now` when nothing usable is stored", () => {
    expect(
      getPullCursorDecision({
        integrationMetadata: null,
        integrationUpdatedAt: null,
        now
      })
    ).toEqual({
      changedSince: now.toISOString(),
      clamped: false,
      source: "fallback"
    });
  });
});

describe("getAdvancedPullCursor", () => {
  it("advances to the max LastUpdatedTime seen, normalizing offsets to UTC", () => {
    expect(
      getAdvancedPullCursor({
        changedSince: "2026-07-08T00:00:00.000Z",
        lastUpdatedTimes: [
          "2026-07-08T23:00:00Z",
          // 18:00 -07:00 = 2026-07-09T01:00:00Z — chronologically later
          // despite the smaller wall-clock time
          "2026-07-08T18:00:00-07:00",
          null
        ]
      })
    ).toBe("2026-07-09T01:00:00.000Z");
  });

  it("never regresses: an empty or all-older change set keeps changedSince", () => {
    expect(
      getAdvancedPullCursor({
        changedSince: "2026-07-08T00:00:00.000Z",
        lastUpdatedTimes: []
      })
    ).toBe("2026-07-08T00:00:00.000Z");

    expect(
      getAdvancedPullCursor({
        changedSince: "2026-07-08T00:00:00.000Z",
        lastUpdatedTimes: ["2026-07-01T00:00:00.000Z", "garbage", null]
      })
    ).toBe("2026-07-08T00:00:00.000Z");
  });
});

describe("getPullIdempotencyScope", () => {
  it("composes with the established idempotency-key scheme", () => {
    expect(
      getSyncOperationIdempotencyKey({
        entityType: "customer",
        entityId: "63",
        direction: "pull-from-accounting",
        scope: getPullIdempotencyScope(
          "2026-07-08T13:07:59-07:00",
          "2026-07-08T00:00:00.000Z"
        )
      })
    ).toBe("customer:63:pull-from-accounting:pull:2026-07-08T13:07:59-07:00");
  });
});

describe("mergePullCursor", () => {
  it("writes settings.pullCursor (NOT under postingSync) preserving every sibling", () => {
    const metadata = {
      credentials: { type: "oauth2", accessToken: "secret" },
      syncConfig: { entities: { customer: { enabled: true } } },
      settings: {
        postingSync: { enabled: true, consolidation: "daily" },
        other: { keep: true },
        pullCursor: "2026-07-01T00:00:00.000Z"
      }
    };

    const merged = mergePullCursor(metadata, "2026-07-08T20:07:59.000Z");

    expect(merged.credentials).toEqual(metadata.credentials);
    expect(merged.syncConfig).toEqual(metadata.syncConfig);
    const settings = merged.settings as Record<string, unknown>;
    expect(settings.postingSync).toEqual({
      enabled: true,
      consolidation: "daily"
    });
    expect(settings.other).toEqual({ keep: true });
    expect(settings.pullCursor).toBe("2026-07-08T20:07:59.000Z");
  });

  it("builds the settings path from nothing", () => {
    expect(mergePullCursor(null, "2026-07-08T00:00:00.000Z")).toEqual({
      settings: { pullCursor: "2026-07-08T00:00:00.000Z" }
    });
  });
});

// What the payment, memo and charge reads find, and what a drain claims, is in
// the ERP's database tests (accounting-sync-journals.test.ts).

// ── v3 posting dispositions (plan) ─────────────────────────

/** Client that throws if touched — non-Payment paths must not query. */
const untouchableClient = new Proxy(
  {},
  {
    get() {
      throw new Error("planJournalPostingOperation touched the client");
    }
  }
) as SupabaseClient<Database>;

const postingEnabledMetadata = (overrides?: {
  postingSync?: Record<string, unknown>;
  entities?: Record<string, Record<string, unknown>>;
}) => ({
  syncConfig: {
    entities: {
      journalEntry: { enabled: true, direction: "push-to-accounting" },
      ...(overrides?.entities ?? {})
    }
  },
  settings: {
    postingSync: { enabled: true, ...(overrides?.postingSync ?? {}) }
  }
});

/**
 * Delegation is resolved by the CALLER, so these tests supply the
 * carbon-owned state directly — which is also what keeps
 * planJournalPostingOperation client-free (pinned by `untouchableClient`).
 */
const carbonOwnedState = (metadata: unknown) => ({
  settings: asCarbonOwnedSettings(resolvePostingSyncSettings(metadata)),
  syncConfig: resolveSyncConfig(metadata)
});

const CARBON_OWNED = carbonOwnedState(null);

describe("planJournalPostingOperation", () => {
  it("skips non-posting events without touching the policy", async () => {
    const plan = await planJournalPostingOperation({
      client: untouchableClient,
      effective: CARBON_OWNED,
      companyId: "co_1",
      event: {
        operation: "INSERT",
        recordId: "je_1",
        new: { id: "je_1", status: "Draft" },
        old: null
      },
      integrationMetadata: postingEnabledMetadata()
    });
    expect(plan.action).toBe("skip");
  });

  it("suffixes reversal pushes and stamps reversal metadata", async () => {
    const plan = await planJournalPostingOperation({
      client: untouchableClient,
      effective: CARBON_OWNED,
      companyId: "co_1",
      event: {
        operation: "UPDATE",
        recordId: "je_1",
        new: { id: "je_1", status: "Reversed", sourceType: "Purchase Receipt" },
        old: { id: "je_1", status: "Posted" }
      },
      integrationMetadata: postingEnabledMetadata()
    });

    expect(plan).toEqual({
      action: "push",
      request: {
        entityType: "journalEntry",
        entityId: "je_1:reversal",
        direction: "push-to-accounting",
        metadata: {
          reversal: true,
          sourceType: "Purchase Receipt",
          granularity: "individual"
        }
      }
    });
  });
});

// ── Truthful-ledger close decisions (v4 spec, Pillar C) ─────────────────────

describe("getSyncOperationCloseDecision", () => {
  const pushOp = { metadata: null, direction: "push-to-accounting" as const };
  const pullOp = { metadata: null, direction: "pull-from-accounting" as const };

  it("fails on an error result, preserving the failure record", () => {
    const decision = getSyncOperationCloseDecision(pushOp, {
      status: "error",
      action: "none",
      localId: "pi_1",
      error: "boom"
    });
    expect(decision).toEqual({
      outcome: "failed",
      record: { errorMessage: "boom" }
    });
  });

  it("records Skipped for a pull that imported nothing, though it names the remote record", () => {
    // A pull always carries the remote id; only a linked Carbon record makes it Completed.
    const decision = getSyncOperationCloseDecision(pullOp, {
      status: "skipped",
      action: "none",
      remoteId: "xero-invoice-1",
      error: "Not imported"
    });
    expect(decision).toEqual({ outcome: "skipped", reason: "Not imported" });
  });

  it("completes a skipped pull of a record already linked in Carbon", () => {
    const decision = getSyncOperationCloseDecision(pullOp, {
      status: "skipped",
      action: "none",
      localId: "si_1",
      remoteId: "xero-invoice-1",
      error: "Carbon is System of Record"
    });
    expect(decision).toEqual({
      outcome: "completed",
      externalId: "xero-invoice-1"
    });
  });

  it("defaults the skip reason when the syncer supplied none", () => {
    const decision = getSyncOperationCloseDecision(pushOp, {
      status: "skipped",
      action: "none",
      localId: "pi_1"
    });
    expect(decision).toEqual({
      outcome: "skipped",
      reason: "Not eligible for sync"
    });
  });

  it("fails a push success that produced no remote id (POSTCONDITION)", () => {
    const decision = getSyncOperationCloseDecision(pushOp, {
      status: "success",
      action: "created",
      localId: "pi_1"
    });
    expect(decision.outcome).toBe("failed");
    if (decision.outcome === "failed") {
      expect(decision.record.errorCode).toBe("POSTCONDITION");
    }
  });

  it("completes a push success with its remote id", () => {
    const decision = getSyncOperationCloseDecision(pushOp, {
      status: "success",
      action: "created",
      localId: "pi_1",
      remoteId: "remote-1"
    });
    expect(decision).toEqual({ outcome: "completed", externalId: "remote-1" });
  });
});

// ── Outbound-sweep decisions (v4 spec, Pillar B) ────────────────────────────

describe("getSweepFloorDate", () => {
  it("ignores a syncFromDate older than the lookback window", () => {
    expect(
      getSweepFloorDate({ todayIso: "2026-08-11", syncFromDate: "2026-01-01" })
    ).toBe("2026-08-04");
  });

  it("accepts a timestamp-shaped syncFromDate (date part only)", () => {
    expect(
      getSweepFloorDate({
        todayIso: "2026-08-11",
        syncFromDate: "2026-08-09T14:00:00.000Z"
      })
    ).toBe("2026-08-09");
  });
});

describe("shouldEnqueueMissingDocument", () => {
  const base = {
    hasMapping: false,
    hasLiveOperation: false,
    latestOperationStatus: null as string | null
  };

  it("leaves documents with a live operation alone", () => {
    expect(
      shouldEnqueueMissingDocument({ ...base, hasLiveOperation: true })
    ).toBe(false);
  });

  it("never re-enqueues parked dispositions (the re-drive rules own those)", () => {
    for (const status of ["Skipped", "Warning", "Failed", "Excluded"]) {
      expect(
        shouldEnqueueMissingDocument({
          ...base,
          latestOperationStatus: status
        }),
        `latest ${status} must not re-enqueue`
      ).toBe(false);
    }
  });
});
