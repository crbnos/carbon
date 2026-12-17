// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { accountingSyncOperationStatus } from "@carbon/database/lifecycle";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  lockIntegrationState,
  patchIntegrationStateIn
} from "../../integrations/state-transaction";
import {
  connectedOrganizationId,
  DEFAULT_SYNC_CONFIG,
  syncEnabledOnConnect
} from "./models";

/**
 * What a ledger's own settings say about how it can take Carbon's records:
 * its home currency, whether it keeps foreign-currency documents, how it
 * computes sales tax, and whether it counts stock. Read from the provider at connect and when sync is
 * turned on, and stored at `metadata.settings.ledgerProfile`. A null field
 * is one the provider does not report.
 */
export type LedgerProfile = {
  homeCurrency: string | null;
  multiCurrency: boolean | null;
  /** `automated`: the ledger computes sales tax itself (QuickBooks AST). */
  salesTax: "classic" | "automated" | null;
  /**
   * The ledger counts stock and books cost of goods itself on each sale of an
   * inventory item, beside the cost journal Carbon sends.
   */
  tracksInventory: boolean | null;
  /** When the profile was read, as an ISO instant. */
  checkedAt: string;
};

/** The ledger profile stored at the last connect or sync switch-on, if any. */
export function storedLedgerProfile(metadata: unknown): LedgerProfile | null {
  const settings = settingsOf(metadata);
  const profile = settings?.ledgerProfile;
  if (!profile || typeof profile !== "object") return null;
  const value = profile as Record<string, unknown>;
  return {
    homeCurrency:
      typeof value.homeCurrency === "string" ? value.homeCurrency : null,
    multiCurrency:
      typeof value.multiCurrency === "boolean" ? value.multiCurrency : null,
    salesTax:
      value.salesTax === "classic" || value.salesTax === "automated"
        ? value.salesTax
        : null,
    tracksInventory:
      typeof value.tracksInventory === "boolean" ? value.tracksInventory : null,
    checkedAt: typeof value.checkedAt === "string" ? value.checkedAt : ""
  };
}

function settingsOf(metadata: unknown): Record<string, unknown> | undefined {
  if (!metadata || typeof metadata !== "object") return;
  const settings = (metadata as { settings?: unknown }).settings;
  return settings && typeof settings === "object"
    ? (settings as Record<string, unknown>)
    : undefined;
}

/**
 * The ledger organization the integration's links were made with: every
 * record, account, tax and dimension mapping names an id in that one
 * organization. Stored at `metadata.settings.linkedOrganizationId`; a row
 * from before the field links to whatever it is connected to.
 */
export function linkedOrganizationId(metadata: unknown): string | undefined {
  const linked = settingsOf(metadata)?.linkedOrganizationId;
  return typeof linked === "string" && linked.length > 0
    ? linked
    : connectedOrganizationId(metadata);
}

/**
 * The integration is connected to another organization than its links were
 * made with. Ledgers reuse id sequences across organizations, so a link
 * would write to an unrelated record in the new one: sync stays locked
 * until the old links are cleared (`resetIntegrationLinks`).
 */
export function pendingOrganizationChange(
  metadata: unknown
): { linked: string; connected: string } | null {
  const connected = connectedOrganizationId(metadata);
  const linked = linkedOrganizationId(metadata);
  return connected && linked && connected !== linked
    ? { linked, connected }
    : null;
}

/** Why the sync switch cannot be turned on, beyond unmapped accounts and tax codes. */
export type SyncSwitchBlocker =
  | { code: "ORGANIZATION_CHANGED"; linked: string; connected: string }
  | {
      code: "HOME_CURRENCY_MISMATCH";
      ledgerCurrency: string;
      companyCurrency: string;
    };

/**
 * The connection problems that keep sync off: links made in another ledger
 * organization, and a ledger whose home currency is not the company's base
 * currency (every amount Carbon sends would be booked in the wrong currency).
 */
export function syncSwitchBlockers(args: {
  metadata: unknown;
  /** The company's base currency code. */
  baseCurrency: string | null;
}): SyncSwitchBlocker[] {
  const blockers: SyncSwitchBlocker[] = [];
  const change = pendingOrganizationChange(args.metadata);
  if (change) blockers.push({ code: "ORGANIZATION_CHANGED", ...change });
  const ledgerCurrency = storedLedgerProfile(args.metadata)?.homeCurrency;
  if (
    ledgerCurrency &&
    args.baseCurrency &&
    ledgerCurrency.toUpperCase() !== args.baseCurrency.toUpperCase()
  ) {
    blockers.push({
      code: "HOME_CURRENCY_MISMATCH",
      ledgerCurrency,
      companyCurrency: args.baseCurrency
    });
  }
  return blockers;
}

/** What a sync-switch blocker tells the person turning sync on. */
export function syncSwitchBlockerMessage(blocker: SyncSwitchBlocker): string {
  switch (blocker.code) {
    case "ORGANIZATION_CHANGED":
      return `This integration is connected to another ledger company (${blocker.connected}) than the one its links were made in (${blocker.linked}). Start fresh with the connected company before turning on sync.`;
    case "HOME_CURRENCY_MISMATCH":
      return `The ledger keeps its books in ${blocker.ledgerCurrency} and this company in ${blocker.companyCurrency}. Connect a ledger company whose home currency is ${blocker.companyCurrency}.`;
  }
}

/**
 * The integration metadata an OAuth (re)connection saves. A reconnect to the
 * SAME organization keeps every stored setting (posting families, pull cursor,
 * dimension slots, sync config) and only swaps the credentials; a new
 * organization starts from the defaults with sync off.
 *
 * The links stay with the organization they were made in: connecting another
 * one keeps `linkedOrganizationId` pointing at the old one, which locks sync
 * until the links are cleared. A company with no links (`hasLinks: false`)
 * is linked to whatever it connects. Callers that cannot tell pass nothing,
 * which keeps the old organization.
 */
export function metadataOnConnect(
  existingMetadata: unknown,
  organizationId: string,
  credentials: Record<string, unknown>,
  options: { hasLinks?: boolean; ledgerProfile?: LedgerProfile | null } = {}
): Record<string, unknown> {
  const sameOrganization =
    connectedOrganizationId(existingMetadata) === organizationId;
  const previous =
    sameOrganization && existingMetadata && typeof existingMetadata === "object"
      ? (existingMetadata as Record<string, unknown>)
      : {};
  const previousSettings =
    previous.settings && typeof previous.settings === "object"
      ? (previous.settings as Record<string, unknown>)
      : {};
  const previousLinked = linkedOrganizationId(existingMetadata);
  const linked =
    options.hasLinks === false || !previousLinked
      ? organizationId
      : previousLinked;
  return {
    ...previous,
    syncConfig: previous.syncConfig ?? DEFAULT_SYNC_CONFIG,
    settings: {
      ...previousSettings,
      syncEnabled: syncEnabledOnConnect(existingMetadata, organizationId),
      linkedOrganizationId: linked,
      ...(options.ledgerProfile ? { ledgerProfile: options.ledgerProfile } : {})
    },
    credentials
  };
}

/**
 * Whether the integration holds any link in this company: a record, account,
 * tax or dimension mapping. A connect with none links the integration to the
 * organization it connects (`metadataOnConnect`).
 */
export async function hasIntegrationLinks(
  client: SupabaseClient<Database>,
  args: { companyId: string; integration: string }
): Promise<{ data: boolean | null; error: unknown }> {
  const { data, error } = await client
    .from("externalIntegrationMapping")
    .select("id")
    .eq("companyId", args.companyId)
    .eq("integration", args.integration)
    .limit(1);
  if (error) return { data: null, error };
  return { data: (data ?? []).length > 0, error: null };
}

/** The reason a cleared operation shows in Sync Activity. */
export const ORGANIZATION_CHANGED_SKIP_REASON =
  "Skipped: the integration was linked to another ledger organization.";

/**
 * Clear what the previous ledger organization left, in one transaction: every
 * link (record, account, tax and dimension mappings), every open sync row,
 * and the tie-out. Each named an id or a balance in that organization. The
 * caller then links the integration to the organization now connected.
 *
 * @returns How many links, operations and tie-out cells were cleared.
 */
export async function clearOrganizationLinks(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; integration: string; userId: string }
): Promise<{ links: number; operations: number; tieOutCells: number }> {
  return withTransaction(db, async (trx) => {
    const links = await trx
      .deleteFrom("externalIntegrationMapping")
      .where("companyId", "=", args.companyId)
      .where("integration", "=", args.integration)
      .returning("id")
      .execute();
    const now = datetime.timestamp();
    const operations = await trx
      .updateTable("accountingSyncOperation")
      .set({
        status: "Skipped",
        errorCode: null,
        errorMessage: ORGANIZATION_CHANGED_SKIP_REASON,
        completedAt: now,
        updatedAt: now,
        updatedBy: args.userId
      })
      .where("companyId", "=", args.companyId)
      .where("integration", "=", args.integration)
      .where("status", "in", accountingSyncOperationStatus.from("Skipped"))
      .returning("id")
      .execute();
    const tieOutCells = await trx
      .deleteFrom("accountingSyncTieOut")
      .where("companyId", "=", args.companyId)
      .where("integration", "=", args.integration)
      .returning("id")
      .execute();
    return {
      links: links.length,
      operations: operations.length,
      tieOutCells: tieOutCells.length
    };
  });
}

/**
 * Start fresh with the organization the integration is connected to, in one
 * transaction: clear the previous organization's links
 * (`clearOrganizationLinks`), then link the integration to the connected one
 * with sync off. It runs under the integration's state lock, so a reconnect
 * cannot land between the check and the write, and a failed write leaves the
 * links as they were.
 *
 * @returns What was cleared, or null when no change is pending: the links
 * already belong to the connected organization.
 */
export async function startFreshWithConnectedOrganization(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; integration: string; userId: string }
): Promise<{ links: number; operations: number; tieOutCells: number } | null> {
  return withTransaction(db, async (trx) => {
    await lockIntegrationState(trx, args.companyId, args.integration);
    const row = await trx
      .selectFrom("companyIntegration")
      .select("metadata")
      .where("companyId", "=", args.companyId)
      .where("id", "=", args.integration)
      .executeTakeFirst();
    const change = pendingOrganizationChange(row?.metadata);
    if (!change) return null;

    const cleared = await clearOrganizationLinks(trx, args);
    // Only these two keys: the credentials and every other setting stay as
    // the connection left them.
    await patchIntegrationStateIn(trx, args.companyId, args.integration, {
      metadata: {
        "settings.syncEnabled": false,
        "settings.linkedOrganizationId": change.connected
      },
      updatedBy: args.userId
    });
    return cleared;
  });
}
