// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A journal dated before the go-live date is held: the ledger's opening
// balances already hold it. Its reversal is held with it, never sent alone.
import { resolvePostingSyncSettings } from "@carbon/ee/accounting";
import { asCarbonOwnedSettings } from "@carbon/ee/sync";
import { describe, expect, it } from "vitest";
import {
  computeReconcileDecision,
  type ReconcileContext,
  type ReconcileEntityInput
} from "./reconcile";

const goLive: ReconcileContext = {
  journalEntryPushEnabled: true,
  entityPushEnabled: true,
  providerSupportsPaymentPush: false,
  settings: asCarbonOwnedSettings(
    resolvePostingSyncSettings({ settings: { postingSync: { enabled: true } } })
  ),
  docSync: {
    invoiceEnabled: true,
    billEnabled: true,
    chargeEnabled: true,
    chargeCreditEnabled: false
  },
  inventoryAdjustmentEnabled: false,
  paymentFamily: null,
  goLiveDate: "2026-11-01"
};

const reconcile = (
  postingDate: string,
  overrides: Partial<ReconcileEntityInput> = {}
) =>
  computeReconcileDecision({
    entityType: "journalEntry",
    entityId: "journal_1",
    snapshot: {
      status: "Reversed",
      sourceType: "Inventory Adjustment",
      postingDate
    },
    hasMappingWithExternalId: false,
    lastSyncedAt: null,
    hasLiveOperation: false,
    latestOperation: null,
    journalCoverage: { normalCovered: false, reversalCovered: false },
    context: goLive,
    ...overrides
  }).actions;

const pushed = (actions: ReturnType<typeof reconcile>) =>
  actions.flatMap((action) =>
    action.kind === "enqueue" ? [action.request.entityId] : []
  );

describe("a reversed journal dated before the go-live date", () => {
  it("is held with its reversal, and says so", () => {
    expect(reconcile("2026-10-31")).toEqual([
      {
        kind: "nothing",
        reason: expect.stringContaining("and its reversal")
      }
    ]);
  });

  it("goes out with its reversal on the history send", () => {
    expect(
      pushed(
        reconcile("2026-10-31", {
          context: { ...goLive, includeBeforeGoLive: true }
        })
      )
    ).toEqual(["journal_1", "journal_1:reversal"]);
  });
});

it("a reversed journal dated on the go-live date goes out with its reversal", () => {
  expect(pushed(reconcile("2026-11-01"))).toEqual([
    "journal_1",
    "journal_1:reversal"
  ]);
});
