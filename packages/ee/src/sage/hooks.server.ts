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

export async function sageHealthcheck(
  companyId: string,
  metadata: Record<string, unknown>
) {
  const provider = getProviderIntegration(
    getCarbonServiceRole(),
    companyId,
    ProviderID.SAGE,
    metadata as ProviderIntegrationMetadata
  );

  return await provider.validate();
}

/**
 * Install/settings-save hook: converge this company's `sage-sync` event
 * subscriptions onto REQUIRED_SYNC_SUBSCRIPTIONS (the code-derived list —
 * see @carbon/ee/accounting core/subscriptions). Runs on install AND on
 * every settings save (onUpdate), so an existing install self-heals when
 * the required set grows.
 */
export async function sageOnInstall(companyId: string) {
  const client = getCarbonServiceRole();
  await ensureProviderSubscriptions(client, companyId, ProviderID.SAGE);
}

export async function sageOnUninstall(companyId: string) {
  const client = getCarbonServiceRole();
  await deleteEventSystemSubscriptionsByName(
    client,
    companyId,
    getSyncSubscriptionName(ProviderID.SAGE)
  );
}
