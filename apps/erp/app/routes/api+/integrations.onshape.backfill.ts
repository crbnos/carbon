// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import {
  getOnshapeIntegration,
  isOnshapeAssetSyncOn
} from "@carbon/ee/onshape";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

const logger = getLogger("erp", "integrations", "onshape-backfill");

export const config = {
  runtime: "nodejs"
};

/**
 * POST: kick off the Onshape released-asset backfill for the current company —
 * through whichever Onshape connection it has (public or Government), so both
 * integrations share this action endpoint.
 * Admin-only. Gated on the SAME configurable flag the job checks
 * (companyIntegration.metadata.assetSyncEnabled) so it can't be run unless the
 * company has turned Onshape asset sync on.
 */
export async function action({ request }: ActionFunctionArgs) {
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Settings.Integrations.Edit
  );

  const integration = await getOnshapeIntegration(client, companyId);

  if (integration.error || !integration.data?.active) {
    return data(
      { error: "Onshape integration not found or inactive" },
      { status: 400 }
    );
  }

  if (!isOnshapeAssetSyncOn(integration.data)) {
    return data(
      {
        error:
          "Onshape asset sync is disabled — enable it on the Onshape integration before running a backfill"
      },
      { status: 400 }
    );
  }

  try {
    await trigger("onshape-backfill", { companyId, userId });
    return data({ success: true, message: "Onshape asset backfill started" });
  } catch (error) {
    logger.error("Failed to start Onshape backfill", { error });
    return data({ error: "Failed to start Onshape backfill" }, { status: 500 });
  }
}
