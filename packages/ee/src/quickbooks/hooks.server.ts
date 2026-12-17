// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET } from "@carbon/auth";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { deleteEventSystemSubscriptionsByName } from "@carbon/database/event";
import {
  ensureProviderSubscriptions,
  getProviderIntegration,
  getSyncSubscriptionName,
  ProviderID,
  type ProviderIntegrationMetadata
} from "@carbon/ee/accounting";
import { getLogger } from "@carbon/logger";
import { resolveIntegrationSecrets } from "../integrations/secrets";
import { intuitRevokeRequest } from "./revoke";

const logger = getLogger("ee", "quickbooks-hooks");

/**
 * The card's health: one read of the connected company, so a revoked grant or
 * a wrong environment shows on the card, not only in failed syncs.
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

/**
 * Uninstall: remove the event subscriptions and end the Intuit grant, so the
 * next Install asks for consent again instead of reusing a grant the user
 * thinks is gone. The stored settings stay, the linked company among them, so
 * a reinstall can tell a company change. A failed revoke is logged: the
 * integration is already off.
 */
export async function quickbooksOnUninstall(companyId: string) {
  const client = getCarbonServiceRole();
  await deleteEventSystemSubscriptionsByName(
    client,
    companyId,
    getSyncSubscriptionName(ProviderID.QUICKBOOKS)
  );

  const integration = await client
    .from("companyIntegration")
    .select("metadata, secretRef")
    .eq("companyId", companyId)
    .eq("id", ProviderID.QUICKBOOKS)
    .maybeSingle();
  if (integration.error) {
    logger.error("Failed to read the QuickBooks grant to revoke", {
      companyId,
      error: integration.error
    });
    return;
  }
  // Without a vault entry the install never connected: no grant to end.
  if (!integration.data?.secretRef) return;
  let metadata: unknown;
  try {
    metadata = await resolveIntegrationSecrets(
      client,
      companyId,
      ProviderID.QUICKBOOKS,
      integration.data.metadata,
      integration.data.secretRef
    );
  } catch (error) {
    logger.error("Failed to read the QuickBooks grant to revoke", {
      companyId,
      error
    });
    return;
  }
  const revoke = intuitRevokeRequest({
    metadata,
    clientId: QUICKBOOKS_CLIENT_ID,
    clientSecret: QUICKBOOKS_CLIENT_SECRET
  });
  if (!revoke) return;
  try {
    const response = await fetch(revoke.url, revoke.init);
    if (!response.ok) {
      logger.error("Intuit refused to revoke the QuickBooks grant", {
        companyId,
        status: response.status
      });
    }
  } catch (error) {
    logger.error("Failed to revoke the QuickBooks grant", { companyId, error });
  }
}
