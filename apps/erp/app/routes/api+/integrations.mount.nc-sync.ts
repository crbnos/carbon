// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import {
  getMountIntegration,
  readMountNcConfig,
  requestMountNcSync
} from "@carbon/ee/mount.server";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "integrations-mount-nc-sync");

export const config = {
  runtime: "nodejs"
};

/**
 * POST — "Send and read NCs now": a run of the NC loop now, with a read of
 * Mount, that also retries every NC whose send waits for a person.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.Integrations.Edit
  );

  const integration = await getMountIntegration(client, companyId);
  const row = integration.data?.[0];
  if (integration.error || !row?.active) {
    return data(
      { error: "Mount integration not found or inactive" },
      { status: 400 }
    );
  }
  if (!readMountNcConfig(row.metadata).enabled) {
    return data(
      { error: "Turn on Send NCs to Mount and run Set up NCs first" },
      { status: 400 }
    );
  }

  try {
    await requestMountNcSync({
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient(),
      companyId,
      now: datetime.timestamp()
    });
  } catch (error) {
    logger.error("Failed to start the Mount NC sync", { companyId, error });
    return data(
      { error: "Failed to start the Mount NC sync" },
      { status: 500 }
    );
  }
  try {
    await trigger("mount-nc-sync", { companyId });
  } catch (error) {
    // Already applied: the minute sweep runs it within a minute.
    logger.error("Failed to request a Mount NC run now", { companyId, error });
  }
  return data({ success: true, message: "Mount NC sync started" });
}
