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
import { pendingOrganizationChange } from "./models";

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
