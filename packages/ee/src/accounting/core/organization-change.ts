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
