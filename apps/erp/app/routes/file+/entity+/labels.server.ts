// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { loadProductLabelItems } from "@carbon/lib/item-print-facts.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCompanySettings } from "~/modules/settings/settings.service";

export async function getEntityLabelData(
  client: SupabaseClient<Database>,
  role: string | null,
  companyId: string,
  trackedEntityId: string
) {
  const [companySettings, labelItems] = await Promise.all([
    getCompanySettings(client, companyId),
    loadProductLabelItems(
      { client, role, serviceRole: getCarbonServiceRole() },
      {
        companyId,
        trackedEntityIds: [trackedEntityId]
      }
    )
  ]);

  const labelItem = labelItems[0];
  if (!labelItem) {
    return { error: "Tracked entity not found" };
  }

  return {
    companySettings,
    labelItem,
    error: null
  };
}
