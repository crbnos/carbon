// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { loadProductLabelItems } from "@carbon/lib/item-print-facts.server";
import { compareLabelItems, type ProductLabelItem } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function getStockTransferLabelItems(
  client: SupabaseClient<Database>,
  role: string | null,
  companyId: string,
  stockTransferId: string,
  lineId?: string
): Promise<ProductLabelItem[]> {
  let query = client
    .from("stockTransferLine")
    .select("id, trackedEntityId")
    .eq("stockTransferId", stockTransferId)
    .not("trackedEntityId", "is", null);

  if (lineId) {
    query = query.eq("id", lineId);
  }

  const { data: lines } = await query;

  const entityIds = [
    ...new Set(
      (lines ?? [])
        .map((l) => l.trackedEntityId)
        .filter((id): id is string => !!id)
    )
  ];

  if (entityIds.length === 0) return [];

  return (
    await loadProductLabelItems(
      { client, role, serviceRole: getCarbonServiceRole() },
      {
        companyId,
        trackedEntityIds: entityIds
      }
    )
  ).sort(compareLabelItems);
}
