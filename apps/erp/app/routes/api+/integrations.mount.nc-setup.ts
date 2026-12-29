// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { getMountIntegration, runMountNcSetup } from "@carbon/ee/mount.server";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

const logger = getLogger("erp", "integrations-mount-nc-setup");

export const config = {
  runtime: "nodejs"
};

/**
 * POST — "Set up NCs": read Mount's NC template, add the fields Carbon needs,
 * and store the matches on the integration. Runs while the person waits; the
 * page reads the matches and warnings from the integration afterwards.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Settings.Integrations.Edit
  );

  const integration = await getMountIntegration(client, companyId);
  if (integration.error || !integration.data?.[0]?.active) {
    return data(
      { error: "Mount integration not found or inactive" },
      { status: 400 }
    );
  }

  try {
    const result = await runMountNcSetup({
      serviceRole: getCarbonServiceRole(),
      companyId,
      userId
    });
    return data({
      success: true,
      message: "NC setup finished",
      created: result.created,
      warnings: result.warnings
    });
  } catch (error) {
    logger.error("Failed to set up Mount NCs", { companyId, error });
    return data(
      {
        error:
          error instanceof Error
            ? `Mount NC setup failed: ${error.message}`
            : "Mount NC setup failed"
      },
      { status: 502 }
    );
  }
}
