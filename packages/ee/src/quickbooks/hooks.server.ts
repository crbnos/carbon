// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { deleteEventSystemSubscriptionsByName } from "@carbon/database/event";
import {
  ensureProviderSubscriptions,
  getProviderIntegration,
  getSyncSubscriptionName,
  ProviderID,
  type ProviderIntegrationMetadata
} from "@carbon/ee/accounting";

/**
 * The card's health: one read of the connected company. A revoked grant or a
 * wrong environment showed Healthy while every sync failed.
 */
export async function quickbooksHealthcheck(
  companyId: string,
  metadata: Record<string, unknown>
) {
  const provider = getProviderIntegration(
    getCarbonServiceRole(),
    companyId,
    ProviderID.QUICKBOOKS,
    metadata as ProviderIntegrationMetadata
  );
  return await provider.validate();
}

/**
 * Install/settings-save hook: converge this company's `quickbooks-sync`
 * event subscriptions onto REQUIRED_SYNC_SUBSCRIPTIONS (the code-derived
 * list — see @carbon/ee/accounting core/subscriptions). The QBO entity
 * syncers have shipped, so the old no-op here left QBO outbound event sync
 * entirely dead — every subscribed table routes to a registered syncer.
 */
export async function quickbooksOnInstall(companyId: string) {
  const client = getCarbonServiceRole();
  await ensureProviderSubscriptions(client, companyId, ProviderID.QUICKBOOKS);
}

export async function quickbooksOnUninstall(companyId: string) {
  const client = getCarbonServiceRole();
  await deleteEventSystemSubscriptionsByName(
    client,
    companyId,
    getSyncSubscriptionName(ProviderID.QUICKBOOKS)
  );
}
