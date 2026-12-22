// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import {
  getMountIntegration,
  getMountNcOverview,
  readMountNcActivity
} from "@carbon/ee/mount.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "integrations-mount-nc-overview");

/**
 * GET — the Mount integration's Non-conformances tab: NCs ready to complete,
 * waiting to complete, or not sent, the count of closes that arrived without
 * a closure disposition, and when the loop started sending and last read Mount.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Settings.Integrations.View
  );
  const [overview, integration] = await Promise.all([
    getMountNcOverview(client, companyId),
    getMountIntegration(client, companyId)
  ]);
  if (overview.error || integration.error) {
    logger.error("Failed to read the Mount NC overview", {
      companyId,
      error: overview.error ?? integration.error
    });
    throw new Response("Failed to load the NCs sent to Mount", { status: 500 });
  }
  return {
    ...overview.data,
    ...readMountNcActivity(integration.data?.[0]?.metadata)
  };
}
