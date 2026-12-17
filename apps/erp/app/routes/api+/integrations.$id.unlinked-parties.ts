// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import {
  countUnlinkedParties,
  UNLINKED_PARTY_CHECK_PROVIDERS
} from "@carbon/ee/accounting";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "integrations-unlinked-parties");

/**
 * GET: how many customers and suppliers have no record in the provider, for
 * the sync switch's confirmation. The count needs an anti-join the Supabase
 * client cannot express, so it runs on Kysely, scoped to the company the
 * gate below admitted.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {
    "settings.integrations": "Edit"
  });

  const integration = params.id;
  if (!integration || !UNLINKED_PARTY_CHECK_PROVIDERS.has(integration)) {
    throw data({ error: "Integration not found" }, { status: 404 });
  }

  try {
    return await countUnlinkedParties(getDatabaseClient(), {
      companyId,
      integration
    });
  } catch (error) {
    logger.error("Failed to count unlinked customers and suppliers", {
      companyId,
      integration,
      error
    });
    throw data(
      { error: "Failed to count unlinked customers and suppliers" },
      { status: 500 }
    );
  }
}
