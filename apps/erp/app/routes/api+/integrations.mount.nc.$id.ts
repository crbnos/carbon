// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getMountNcPanel } from "@carbon/ee/mount.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "integrations-mount-nc");

/**
 * GET — the Mount panel of one issue: Mount's status, closure disposition and
 * closing comment, and where the completion stands. Null when the issue was
 * never sent.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Quality.Issues.View
  );
  const { id } = params;
  if (!id) throw new Response("Issue not found", { status: 404 });

  const panel = await getMountNcPanel(client, companyId, id);
  if (panel.error) {
    logger.error("Failed to read the Mount link of an issue", {
      companyId,
      issueId: id,
      error: panel.error
    });
    throw new Response("Failed to load the issue's Mount status", {
      status: 500
    });
  }
  return { panel: panel.data };
}
