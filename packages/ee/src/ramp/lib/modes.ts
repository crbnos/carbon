// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * What each Ramp install mode permits.
 *
 * The mode is chosen before consent and fixed for the life of the install (see
 * `spend/types.ts`), so everything here is a CEILING: a settings toggle can
 * narrow it but never widen it. Defaulting the toggles off instead would let a
 * later settings save silently re-enable an inbound pull that the mode's scopes
 * do not even cover — and in push-only that would recreate the AP double-count
 * fixed on 2026-09-10.
 */

import type { SpendEntityCeiling } from "../../spend/sync-config";
import {
  DEFAULT_SPEND_INSTALL_MODE,
  isSpendInstallMode,
  type SpendInstallMode
} from "../../spend/types";
import type { SpendCapabilities } from "../../sync/capabilities";
import type { InstallContext } from "../../sync/topology";
import { rampAccountingIntegration } from "./connection-status";
import { type RampIntegrationMetadata, readRampSyncGate } from "./models";

/** Ramp's own vocabulary for the things it sends Carbon. */
export type RampInboundFamily =
  | "transactions"
  | "transfers"
  | "cashbacks"
  | "bills"
  | "billPayments"
  | "reimbursements"
  | "repayments"
  | "vendors"
  | "receipts";

/** What Ramp sends the system holding its accounting connection. */
const SEAT_HOLDER_FAMILIES: readonly RampInboundFamily[] = [
  "transactions",
  "transfers",
  "cashbacks",
  "bills",
  "billPayments",
  "reimbursements",
  "repayments"
];

export type RampModeProfile = {
  capabilities: SpendCapabilities;
  /** Outbound entities this mode may push at all. */
  outboundCeiling: SpendEntityCeiling;
  /** Inbound families this mode may pull at all. */
  inboundCeiling: ReadonlySet<RampInboundFamily>;
};

export const RAMP_MODE_PROFILES: Record<SpendInstallMode, RampModeProfile> = {
  /** Carbon holds Ramp's accounting-connection seat — today's behaviour. */
  provider: {
    capabilities: {
      role: "spend",
      transport: "rest",
      supportsWebhooks: true,
      ownsRemoteCodingSurface: true,
      ownsLedgerFamilies: [],
      // A Ramp spend-vendor create needs a contact email AND a country (plus a
      // state for US), all verified live 2026-09-28. BOTH modes push vendors and
      // bills, so both need it. On the mode profiles rather than beside them
      // because everything else about Ramp's capabilities already lives here.
      requiresPartyContactAndLocation: ["supplier"]
    },
    outboundCeiling: { purchaseOrder: true, bill: true },
    inboundCeiling: new Set(SEAT_HOLDER_FAMILIES)
  },

  /**
   * Another system holds the seat. Carbon pushes documents in and takes back
   * what tells a Carbon invoice it was paid, and, each behind a switch that is
   * off until someone turns it on, the bills for Carbon's own purchase orders,
   * the receipts of card charges matched to them, and the vendors added in
   * Ramp.
   */
  "push-only": {
    capabilities: {
      role: "spend",
      transport: "rest",
      supportsWebhooks: true,
      // Carbon does NOT hold the accounting connection, so the coding options
      // Ramp offers belong to whichever system does — anything Carbon pushes
      // must carry THAT system's identifiers (slice 5).
      ownsRemoteCodingSurface: false,
      // Ramp → the other provider is the GL path for payables, so Carbon stops
      // forwarding AP. `applyLedgerDelegation` turns this into
      // `families.ap = "none"` PLUS disabling AP's backing entities, derived
      // from POSTING_POLICY rather than a hard-coded "bill".
      ownsLedgerFamilies: ["ap"],
      requiresPartyContactAndLocation: ["supplier"]
    },
    outboundCeiling: { purchaseOrder: true, bill: true },
    // Every other family is the seat-holder's to post, and pulling one here
    // would double-count against the ledger they already own. An order's bill
    // does not: the `ap` family is delegated above, so Carbon's invoice for it
    // never reaches that ledger as a second bill. A card charge's receipt is a
    // file only: Carbon posts nothing for the charge.
    inboundCeiling: new Set<RampInboundFamily>([
      "billPayments",
      "bills",
      "vendors",
      "receipts"
    ])
  }
};

/**
 * The stored mode, defaulting to `provider`.
 *
 * An install that predates modes has no `syncMode` and must resolve to today's
 * behaviour — anything else would silently change what an existing customer's
 * integration does.
 */
export function resolveRampMode(
  metadata: Pick<RampIntegrationMetadata, "syncMode">
): SpendInstallMode {
  return isSpendInstallMode(metadata.syncMode)
    ? metadata.syncMode
    : DEFAULT_SPEND_INSTALL_MODE;
}

export function resolveRampModeProfile(
  metadata: Pick<RampIntegrationMetadata, "syncMode">
): RampModeProfile {
  return RAMP_MODE_PROFILES[resolveRampMode(metadata)];
}

/**
 * One install's capabilities, from its stored metadata: the mode's, and with
 * the bill adjustment switch on, the `ap` family as one Carbon still adjusts.
 * Given the company's accounting integration, adjustments go to it only while
 * it is the system holding Ramp's accounting connection
 * (`rampAccountingIntegration`): Ramp's bills are booked there.
 */
export function resolveRampCapabilities(
  stored: unknown,
  context?: InstallContext
): SpendCapabilities {
  const gate = readRampSyncGate(stored);
  const { capabilities } = resolveRampModeProfile(gate);
  const holder = (stored as { accountingConnectionProvider?: unknown } | null)
    ?.accountingConnectionProvider;
  const adjusts =
    capabilities.ownsLedgerFamilies.includes("ap") &&
    gate.sync.pushBillAdjustments &&
    (!context ||
      rampAccountingIntegration(
        typeof holder === "string" ? holder : undefined,
        context.accountingIntegrationId
      ) !== undefined);
  return adjusts
    ? { ...capabilities, adjustedLedgerFamilies: ["ap"] }
    : capabilities;
}

/**
 * Whether Carbon holds Ramp's accounting-connection seat.
 *
 * This is the ONE gate behind every call that needs `accounting:write`. Ramp
 * exposes no token-revocation endpoint (confirmed 2026-09-25 against both
 * `llms-api.txt` and the OpenAPI spec — the only disconnect-shaped endpoint is
 * `DELETE /accounting/connection`, which retires the connection, not the grant),
 * so a reinstall CANNOT narrow a previously granted scope set. A push-only
 * install may therefore still HOLD `accounting:write`.
 *
 * The product decision was to accept that stale grant and make "Carbon never
 * USES it" the enforcement instead. That only holds if every write-scope call
 * sits behind this predicate, so keep the list here current:
 *
 * - `POST /accounting/connection`   (ensureRampConnection)
 * - `DELETE /accounting/connection` (uninstall)
 * - `POST /accounting/accounts`     (pushChartOfAccounts)
 * - `POST /accounting/fields`       (pushCostCenters / pushProjects)
 * - `POST /accounting/field-options`(pushCostCenters / pushProjects)
 * - `POST /accounting/syncs`        (confirmSyncs)
 */
export function rampOwnsCodingSurface(
  metadata: Pick<RampIntegrationMetadata, "syncMode">
): boolean {
  return resolveRampModeProfile(metadata).capabilities.ownsRemoteCodingSurface;
}

/**
 * Whether a Ramp bank payment is booked on the day it completed rather than
 * the day Ramp started it (`rampBillPaymentDay`; a card-paid bill keeps the
 * start day). Where another system books Ramp's payables, Ramp posts each
 * payment there on its completion day, and Carbon's ledger must agree with
 * that one at month end. An install with no stored mode keeps the start day
 * it always used.
 */
export function rampBooksPaymentsOnCompletion(
  metadata: Pick<RampIntegrationMetadata, "syncMode">
): boolean {
  return resolveRampModeProfile(
    metadata
  ).capabilities.ownsLedgerFamilies.includes("ap");
}

/**
 * Each push-only bill payment account, and the seat holder's account it falls
 * back to while it is not set. Installs that predate the push-only pair read the
 * seat holder's, and one that changed mode still stores them.
 */
const BILL_PAYMENT_FALLBACKS = {
  billPaymentBankAccountId: "statementBankAccountId",
  billPaymentCardAccountId: "cardLiabilityAccountId"
} as const;

type BillPaymentSetting = keyof typeof BILL_PAYMENT_FALLBACKS;

/**
 * The accounts a bill paid in Ramp comes out of. An install that does not hold
 * the seat posts no card journal, so it names these two on their own; without
 * them it falls back to the seat holder's pair, which is what it read before.
 */
export function rampBillPaymentAccounts(
  metadata: Pick<
    RampIntegrationMetadata,
    | "syncMode"
    | "billPaymentBankAccountId"
    | "billPaymentCardAccountId"
    | "statementBankAccountId"
    | "cardLiabilityAccountId"
  >
): { bankAccountId: string | undefined; cardAccountId: string | undefined } {
  const own = !rampOwnsCodingSurface(metadata);
  return {
    bankAccountId:
      (own && metadata.billPaymentBankAccountId) ||
      metadata.statementBankAccountId,
    cardAccountId:
      (own && metadata.billPaymentCardAccountId) ||
      metadata.cardLiabilityAccountId
  };
}

/**
 * The bill payment accounts the settings form shows an install that does not
 * hold the seat: the ones a run pays from, fallback included, since that mode
 * does not offer the fallback accounts.
 */
export function rampBillPaymentAccountsShown(
  metadata: Record<string, unknown>
): Partial<Record<BillPaymentSetting, string>> {
  const gate = readRampSyncGate(metadata);
  if (rampOwnsCodingSurface(gate)) return {};
  const text = (key: string) =>
    typeof metadata[key] === "string" ? (metadata[key] as string) : undefined;
  const { bankAccountId, cardAccountId } = rampBillPaymentAccounts({
    syncMode: gate.syncMode,
    billPaymentBankAccountId: text("billPaymentBankAccountId"),
    billPaymentCardAccountId: text("billPaymentCardAccountId"),
    statementBankAccountId: text("statementBankAccountId"),
    cardLiabilityAccountId: text("cardLiabilityAccountId")
  });
  return {
    ...(bankAccountId ? { billPaymentBankAccountId: bankAccountId } : {}),
    ...(cardAccountId ? { billPaymentCardAccountId: cardAccountId } : {})
  };
}

/**
 * The fallback accounts a settings save clears: in an install that does not hold
 * the seat, a bill payment account saved blank clears the account it falls back
 * to, so blank records no payments from that rail. A save that leaves the
 * account out clears nothing.
 *
 * @param metadata - The stored settings with the saved ones laid over them.
 */
export function rampBillPaymentFallbacksCleared(
  metadata: Record<string, unknown>
): string[] {
  if (rampOwnsCodingSurface(readRampSyncGate(metadata))) return [];
  return (
    Object.entries(BILL_PAYMENT_FALLBACKS) as [BillPaymentSetting, string][]
  ).flatMap(([setting, fallback]) =>
    Object.hasOwn(metadata, setting) &&
    (metadata[setting] === undefined ||
      metadata[setting] === null ||
      metadata[setting] === "")
      ? [fallback]
      : []
  );
}

/**
 * Whether an inbound family runs: the mode's ceiling AND the customer's toggle.
 *
 * The ceiling is checked FIRST and independently — a toggle cannot turn on a
 * family whose scope the install never requested, and a family Ramp would 403 on
 * should not even be attempted.
 *
 * The stored toggles do not map onto `GlobalSyncConfig` entity types:
 * transactions, transfers, cashbacks AND repayments all post as `charge`, so
 * routing this through the resolved entities would collapse `pullTransactions`
 * and `pullReimbursements` into one switch. The ceiling is therefore per-FAMILY,
 * in Ramp's own vocabulary.
 */
export function isRampInboundFamilyEnabled(
  family: RampInboundFamily,
  metadata: Pick<RampIntegrationMetadata, "syncMode" | "sync">
): boolean {
  if (!resolveRampModeProfile(metadata).inboundCeiling.has(family)) {
    return false;
  }

  const { sync } = metadata;
  const ownsSeat = rampOwnsCodingSurface(metadata);
  switch (family) {
    case "transactions":
    case "transfers":
    case "cashbacks":
      return sync.pullTransactions;
    case "bills":
      return ownsSeat ? sync.pullBills : sync.pullOrderBills;
    case "billPayments":
      return sync.pullBills;
    case "vendors":
      return sync.pullVendors;
    case "receipts":
      return sync.pullOrderCardReceipts;
    case "reimbursements":
    case "repayments":
      return sync.pullReimbursements;
  }
}
