// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getMountNcOverview } from "@carbon/ee/mount.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "integrations-mount-nc-overview");

/**
 * GET — the Mount integration's Non-conformances tab: NCs ready to complete,
 * waiting to complete, or not sent, and the count of closes that arrived
 * without a closure disposition.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "settings.integrations": "View"
  });
  const overview = await getMountNcOverview(client, companyId);
  if (overview.error) {
    logger.error("Failed to read the Mount NC overview", {
      companyId,
      error: overview.error
    });
    throw new Response("Failed to load the NCs sent to Mount", { status: 500 });
  }
  return overview.data;
}
