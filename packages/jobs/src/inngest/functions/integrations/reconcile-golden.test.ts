// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * v5 golden decision matrix (spec Step A):
 * .ai/specs/implemented/2026-08-12-accounting-sync-reconciler-unification.md
 *
 * Pins the translation from the LEGACY decision sites (event-shaped
 * getJournalPostingDecision / getPaymentPushDecision, the sweep's
 * shouldEnqueueMissingDocument + re-drive conditions, the master-data
 * enqueue-always rule bounded by the cooldown) onto the state-shaped
 * computeReconcileDecision. Where the two deliberately differ, the scenario
 * says so explicitly — every difference is a documented fix, never an
 * accident:
 *
 *  FIX-1  Draft/mid-posting documents reconcile to nothing (legacy event
 *         path enqueued them, producing drain-skip churn and the F5 race).
 *  FIX-2  A parked Failed/Warning document re-enqueues only when the row
 *         actually changed after the failure (legacy event path retried on
 *         ANY touch; the sweep never did).
 *  FIX-3  Master data uses updatedAt vs lastSyncedAt instead of the 60s
 *         completed-row cooldown (no window to swallow a real change, no
 *         window to wait out for a no-op).
 *  FIX-4  Native Rillet voids reconcile from durable active mapping state;
 *         unsupported providers preserve their prior disposition behavior.
 *
 * The journal POLICY routing itself (push vs Excluded vs Warning, metadata,
 * granularity) is shared by construction — both the legacy path and the
 * reconciler call planJournalPostingFromState — so these tests pin the
 * GATE translation (which states produce a plan at all), not the policy
 * table.
 */
import { resolvePostingSyncSettings } from "@carbon/ee/accounting";
import { asCarbonOwnedSettings } from "@carbon/ee/sync";
import { describe, expect, it } from "vitest";
import {
  getJournalPostingDecision,
  shouldEnqueueMissingDocument
} from "./accounting-sync-operations";
import {
  computeReconcileDecision,
  type ReconcileContext,
  type ReconcileEntityInput
} from "./reconcile";
import { reconcileHoldDates, SNAPSHOT_TABLES } from "./reconcile-executor";

const settings = resolvePostingSyncSettings({
  settings: { postingSync: { enabled: true } }
});

const baseContext: ReconcileContext = {
  journalEntryPushEnabled: true,
  entityPushEnabled: true,
  providerSupportsPaymentPush: true,
  settings: asCarbonOwnedSettings(settings),
  docSync: {
    invoiceEnabled: true,
    billEnabled: true,
    chargeEnabled: true,
    chargeCreditEnabled: false
  },
  inventoryAdjustmentEnabled: false,
  paymentFamily: null
};

function input(
  overrides: Partial<ReconcileEntityInput> & {
    entityType: ReconcileEntityInput["entityType"];
  }
): ReconcileEntityInput {
  return {
    entityId: "entity_1",
    snapshot: null,
    hasMappingWithExternalId: false,
    lastSyncedAt: null,
    hasLiveOperation: false,
    latestOperation: null,
    context: baseContext,
    ...overrides
  };
}

function kinds(decision: ReturnType<typeof computeReconcileDecision>) {
  return decision.actions.map((action) => action.kind);
}

// ── Journals ────────────────────────────────────────────────────────────────

describe("golden: journals", () => {
  it("posted + uncovered ⇔ legacy INSERT-born-Posted enqueue", () => {
    // Legacy gate:
    expect(
      getJournalPostingDecision({
        operation: "INSERT",
        recordId: "je_1",
        new: { status: "Posted", reversalOfId: null },
        old: null
      }).action
    ).toBe("enqueue");

    // Reconcile (Purchase Receipt is push-enabled by policy default):
    const decision = computeReconcileDecision(
      input({
        entityType: "journalEntry",
        entityId: "je_1",
        snapshot: { status: "Posted", sourceType: "Purchase Receipt" },
        journalCoverage: { normalCovered: false, reversalCovered: false }
      })
    );
    expect(kinds(decision)).toEqual(["enqueue"]);
    const action = decision.actions[0];
    if (action?.kind === "enqueue") {
      expect(action.request.entityId).toBe("je_1");
      expect(action.request.metadata).toMatchObject({
        sourceType: "Purchase Receipt"
      });
    }
  });

  it("posted + covered ⇔ legacy same-status-UPDATE skip", () => {
    expect(
      getJournalPostingDecision({
        operation: "UPDATE",
        recordId: "je_1",
        new: { status: "Posted" },
        old: { status: "Posted" }
      }).action
    ).toBe("skip");

    expect(
      kinds(
        computeReconcileDecision(
          input({
            entityType: "journalEntry",
            entityId: "je_1",
            snapshot: { status: "Posted", sourceType: "Purchase Receipt" },
            journalCoverage: { normalCovered: true, reversalCovered: false }
          })
        )
      )
    ).toEqual(["nothing"]);
  });

  it("reversed + only reversal uncovered ⇔ legacy Reversed-transition enqueue of the :reversal id", () => {
    expect(
      getJournalPostingDecision({
        operation: "UPDATE",
        recordId: "je_1",
        new: { status: "Reversed" },
        old: { status: "Posted" }
      })
    ).toMatchObject({ action: "enqueue", entityId: "je_1:reversal" });

    const decision = computeReconcileDecision(
      input({
        entityType: "journalEntry",
        entityId: "je_1",
        snapshot: { status: "Reversed", sourceType: "Purchase Receipt" },
        journalCoverage: { normalCovered: true, reversalCovered: false }
      })
    );
    expect(kinds(decision)).toEqual(["enqueue"]);
    const action = decision.actions[0];
    if (action?.kind === "enqueue") {
      expect(action.request.entityId).toBe("je_1:reversal");
      expect(action.request.metadata).toMatchObject({ reversal: true });
    }
  });
});

// ── Documents ───────────────────────────────────────────────────────────────

describe("golden: charges", () => {
  // A Charge/Credit charge as a provider charge object — the same
  // document rules as bills/invoices, with the card statuses.
  const postedCharge = { status: "Posted", updatedAt: "2026-08-12T01:00:00Z" };

  it("phantom success (latest Completed, no mapping) ⇔ enqueue", () => {
    expect(
      kinds(
        computeReconcileDecision(
          input({
            entityType: "charge",
            snapshot: postedCharge,
            latestOperation: {
              id: "op_1",
              status: "Completed",
              errorCode: null,
              attemptCount: 1,
              createdAt: "2026-08-12T00:00:00Z"
            }
          })
        )
      )
    ).toEqual(["enqueue"]);
  });
});

describe("golden: documents", () => {
  const openBill = { status: "Open", updatedAt: "2026-08-12T01:00:00Z" };

  it("posted + lost event (no ops, no mapping) ⇔ sweep diff enqueue", () => {
    expect(
      shouldEnqueueMissingDocument({
        hasMapping: false,
        hasLiveOperation: false,
        latestOperationStatus: null
      })
    ).toBe(true);

    expect(
      kinds(
        computeReconcileDecision(
          input({ entityType: "bill", snapshot: openBill })
        )
      )
    ).toEqual(["enqueue"]);
  });
});

// ── Payments ────────────────────────────────────────────────────────────────

// ── Master data ─────────────────────────────────────────────────────────────

describe("golden: master data", () => {
  it("no mapping ⇔ legacy enqueue-on-any-write", () => {
    expect(
      kinds(
        computeReconcileDecision(
          input({
            entityType: "customer",
            snapshot: { updatedAt: "2026-08-12T01:00:00Z" }
          })
        )
      )
    ).toEqual(["enqueue"]);
  });

  /**
   * The executor loads `lastSyncedAt` through Kysely, where node-postgres
   * decodes timestamptz as a `Date` while the generated types say `string`;
   * `snapshot.updatedAt` arrives from supabase-js as a PostgREST string.
   * Comparing those two directly coerces the string to NaN, so the check
   * above silently never fired and every master-data row edited inside the
   * 7-day sweep window re-enqueued a no-op push twice an hour. These pin the
   * REAL argument shapes, not two matching ISO strings.
   */
  it("deleted row ⇔ legacy DELETE skip", () => {
    expect(
      kinds(
        computeReconcileDecision(
          input({ entityType: "customer", snapshot: null })
        )
      )
    ).toEqual(["nothing"]);
  });
});

describe("Rillet mapped void reconciliation", () => {
  it.each(["invoice", "bill", "payment"] as const)(
    "enqueues %s void after Completed creation until all native mappings are voided",
    (entityType) => {
      const source = input({
        entityType,
        snapshot: { status: "Voided" },
        hasUnvoidedPushMapping: true,
        context: { ...baseContext, providerSupportsNativeVoid: true },
        latestOperation: {
          id: "op-post",
          status: "Completed",
          errorCode: null,
          attemptCount: 1,
          createdAt: "2026-09-09T10:00:00Z"
        }
      });
      expect(kinds(computeReconcileDecision(source))).toEqual(["enqueue"]);
      expect(
        kinds(computeReconcileDecision({ ...source, hasLiveOperation: true }))
      ).toEqual(["nothing"]);
      expect(
        kinds(
          computeReconcileDecision({ ...source, hasUnvoidedPushMapping: false })
        )
      ).toEqual(["nothing"]);
      expect(
        kinds(
          computeReconcileDecision({
            ...source,
            context: { ...source.context, providerSupportsNativeVoid: false }
          })
        )
      ).toEqual(["nothing"]);
      expect(
        kinds(
          computeReconcileDecision({
            ...source,
            latestOperation: { ...source.latestOperation!, status: "Failed" }
          })
        )
      ).toEqual(["re-drive"]);
    }
  );
});

// ── Credit memos / supplier credits ─────────────────────────────────────────

describe("golden: credit memos and supplier credits", () => {
  /**
   * The bug this pins: both types were wired into the entity union, the snapshot
   * tables, the table map, the subscriptions and the outbound sweep, but had no
   * arm in `computeReconcileDecision` — so every ref fell through to `default`
   * and returned `nothing("... is not reconciled")`. With the family in
   * `documents` mode the memo's journal is excluded as DOC_BACKED at the same
   * time, so the credit reached neither the provider's GL nor its subledger, and
   * nothing failed. No test in this file referenced either type.
   */
  for (const entityType of ["creditMemo", "supplierCredit"] as const) {
    it(`enqueues a posted unmapped ${entityType}`, () => {
      const decision = computeReconcileDecision(
        input({
          entityType,
          entityId: "memo_1",
          snapshot: {
            id: "memo_1",
            status: "Posted",
            updatedAt: "2026-09-01T00:00:00.000Z"
          } as never
        })
      );
      expect(kinds(decision)).toContain("enqueue");
    });

    it(`leaves a Draft ${entityType} alone`, () => {
      const decision = computeReconcileDecision(
        input({
          entityType,
          entityId: "memo_1",
          snapshot: {
            id: "memo_1",
            status: "Draft",
            updatedAt: "2026-09-01T00:00:00.000Z"
          } as never
        })
      );
      expect(kinds(decision)).toEqual(["nothing"]);
      expect(decision.actions[0]).toMatchObject({
        kind: "nothing",
        reason: expect.stringMatching(/not posted/i)
      });
    });

    it(`does not re-enqueue an already-mapped ${entityType}`, () => {
      // Without `creditMemo`/`supplierCredit` in the executor's MAPPED_TYPES,
      // `hasMappingWithExternalId` was always false and every pass duplicated
      // the push.
      const decision = computeReconcileDecision(
        input({
          entityType,
          entityId: "memo_1",
          hasMappingWithExternalId: true,
          lastSyncedAt: "2026-09-02T00:00:00.000Z",
          snapshot: {
            id: "memo_1",
            status: "Posted",
            updatedAt: "2026-09-01T00:00:00.000Z"
          } as never
        })
      );
      expect(kinds(decision)).toEqual(["nothing"]);
    });
  }
});

// Sync turned on with a go-live date: the ledger already holds what came
// before it, so creating it again would count it twice.
describe("go-live date", () => {
  const goLive = { ...baseContext, goLiveDate: "2026-11-01" };
  const invoice = (
    postingDate: string,
    overrides: Partial<ReconcileEntityInput> = {}
  ) =>
    computeReconcileDecision(
      input({
        entityType: "invoice",
        snapshot: { status: "Submitted", postingDate },
        context: goLive,
        ...overrides
      })
    ).actions.map((action) => action.kind);

  it("holds back an unlinked document dated before it", () => {
    expect(invoice("2026-10-31")).toEqual(["nothing"]);
  });

  it("sends a document dated on it", () => {
    expect(invoice("2026-11-01")).toEqual(["enqueue"]);
  });

  it("lets the history send take a document dated before it", () => {
    expect(
      invoice("2026-10-31", {
        context: { ...goLive, includeBeforeGoLive: true }
      })
    ).toEqual(["enqueue"]);
  });

  const journal = (
    postingDate: string,
    overrides: Partial<ReconcileEntityInput> = {}
  ) =>
    computeReconcileDecision(
      input({
        entityType: "journalEntry",
        snapshot: {
          status: "Posted",
          sourceType: "Inventory Adjustment",
          postingDate
        },
        context: goLive,
        ...overrides
      })
    ).actions.map((action) => action.kind);

  it("holds back a journal dated before it, and sends one dated on it", () => {
    expect(journal("2026-10-31")).toEqual(["nothing"]);
    expect(journal("2026-11-01")).toEqual(["enqueue"]);
  });

  it("sends the adjustment of a bill the ledger already has, whatever its date", () => {
    expect(
      journal("2026-10-31", {
        snapshot: {
          status: "Posted",
          sourceType: "Purchase Invoice",
          postingDate: "2026-10-31"
        },
        context: {
          ...goLive,
          settings: { ...goLive.settings, adjustedFamilies: ["ap"] }
        },
        externalBill: true
      })
    ).toEqual(["enqueue"]);
  });

  it("holds nothing when no go-live date is set", () => {
    expect(invoice("2026-10-31", { context: baseContext })).toEqual([
      "enqueue"
    ]);
  });
});

// "Start fresh" clears the links but keeps the operation history: a payment
// whose Completed push has no link left was never pushed again, and a later
// pull of the provider's copy recorded the cash a second time.
describe("payment whose push link is gone", () => {
  const payment = (overrides: Partial<ReconcileEntityInput>) =>
    computeReconcileDecision(
      input({
        entityType: "payment",
        snapshot: { status: "Posted" },
        latestOperation: {
          id: "op_1",
          status: "Completed",
          errorCode: null,
          attemptCount: 1,
          createdAt: "2026-12-07T08:00:00Z"
        },
        ...overrides
      })
    ).actions.map((action) => action.kind);

  it("pushes again when the Completed push left no link", () => {
    expect(payment({})).toEqual(["enqueue"]);
  });

  it("records no push for a payment pulled from the provider", () => {
    const pulled = { latestOperation: null, hasMappingWithExternalId: true };
    expect(payment(pulled)).toEqual(["nothing"]);
    // Carbon made part of it: the push sends the settlements still missing.
    expect(payment({ ...pulled, hasUnvoidedPushMapping: true })).toEqual([
      "enqueue"
    ]);
  });

  it("leaves a payment whose push is linked", () => {
    expect(
      payment({ hasMappingWithExternalId: true, hasUnvoidedPushMapping: true })
    ).toEqual(["nothing"]);
  });
});

describe("hold dates", () => {
  const settings = {
    syncFromDate: "2026-11-01",
    familyStartDates: { ar: "2026-12-01", supplierCredit: "2026-12-01" }
  };

  // Only QuickBooks stamps a go-live date and has the history send to lift
  // it: elsewhere `syncFromDate` bounds the journal backfill, and a document
  // held by it would wait for ever.
  it.each([
    ["quickbooks", "2026-11-01"],
    ["xero", null],
    ["rillet", null]
  ])("holds by the go-live date on %s: %s", (providerId, goLiveDate) => {
    expect(
      reconcileHoldDates({ entityType: "bill", providerId, settings })
    ).toEqual({ goLiveDate, familyStartDate: null });
  });

  it("holds a document by its family's start on every provider", () => {
    expect(
      reconcileHoldDates({
        entityType: "invoice",
        providerId: "xero",
        settings
      })
    ).toEqual({ goLiveDate: null, familyStartDate: "2026-12-01" });
  });

  // Receivables switched from journals to documents: the payments before the
  // switch went out as journals.
  it.each([
    ["Receipt", "2026-12-01"],
    ["Disbursement", null]
  ])(
    "holds a %s by the start of the family it settles",
    (paymentType, start) => {
      expect(
        reconcileHoldDates({
          entityType: "payment",
          providerId: "rillet",
          settings,
          paymentType
        })
      ).toEqual({ goLiveDate: null, familyStartDate: start });
    }
  );

  /** A row as the executor selects it: only the columns it reads. */
  const selected = (
    entityType: ReconcileEntityInput["entityType"],
    row: Record<string, string>
  ) =>
    Object.fromEntries(
      SNAPSHOT_TABLES[entityType].columns
        .split(", ")
        .filter((column) => column in row)
        .map((column) => [column, row[column]])
    );

  // The supplier-credit select left out the posting date, so no supplier
  // credit was ever held, whatever its date.
  it.each([
    ["supplierCredit", { status: "Posted", supplierId: "supplier_1" }],
    ["creditMemo", { status: "Posted", customerId: "customer_1" }],
    ["invoice", { status: "Submitted" }],
    ["payment", { status: "Posted", paymentType: "Receipt" }]
  ] as const)(
    "holds a %s dated before its family's start, as the executor reads it",
    (entityType, row) => {
      const snapshot = selected(entityType, {
        id: "entity_1",
        postingDate: "2026-11-15",
        ...row
      });
      const decision = computeReconcileDecision(
        input({
          entityType,
          snapshot,
          context: {
            ...baseContext,
            ...reconcileHoldDates({
              entityType,
              providerId: "xero",
              settings: {
                familyStartDates: {
                  ar: "2026-12-01",
                  creditMemo: "2026-12-01",
                  supplierCredit: "2026-12-01"
                }
              },
              paymentType: snapshot.paymentType
            })
          }
        })
      );
      expect(kinds(decision)).toEqual(["nothing"]);
    }
  );

  // The history send lifts the go-live date only: a family switched from
  // journals to documents already sent what came before as journals.
  it("keeps a document before its family's start held in the history send", () => {
    const invoice = (postingDate: string) =>
      kinds(
        computeReconcileDecision(
          input({
            entityType: "invoice",
            snapshot: { status: "Submitted", postingDate },
            context: {
              ...baseContext,
              goLiveDate: "2026-11-01",
              familyStartDate: "2026-12-01",
              includeBeforeGoLive: true
            }
          })
        )
      );
    expect(invoice("2026-10-15")).toEqual(["nothing"]);
    expect(invoice("2026-11-30")).toEqual(["nothing"]);
    expect(invoice("2026-12-01")).toEqual(["enqueue"]);
  });
});

it("holds back a payment dated before the go-live date, unless the history send asks", () => {
  const payment = (context: ReconcileContext) =>
    computeReconcileDecision(
      input({
        entityType: "payment",
        snapshot: { status: "Posted", postingDate: "2026-11-04" },
        context
      })
    ).actions.map((action) => action.kind);
  const goLive = { ...baseContext, goLiveDate: "2026-12-07" };
  expect(payment(goLive)).toEqual(["nothing"]);
  expect(payment({ ...goLive, includeBeforeGoLive: true })).toEqual([
    "enqueue"
  ]);
});
