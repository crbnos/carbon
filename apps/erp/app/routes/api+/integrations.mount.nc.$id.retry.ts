// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import {
  getMountIntegration,
  readMountNcConfig,
  retryMountNcs
} from "@carbon/ee/mount.server";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "integrations-mount-nc-retry");

export const config = {
  runtime: "nodejs"
};

/** POST — send one issue to Mount again after its send failed. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Quality.Issues.Edit
  );
  const { id } = params;
  if (!id) return data({ error: "Issue not found" }, { status: 404 });

  const integration = await getMountIntegration(client, companyId);
  const row = integration.data?.[0];
  if (
    integration.error ||
    !row?.active ||
    !readMountNcConfig(row.metadata).enabled
  ) {
    return data(
      { error: "Send NCs to Mount is off for this company" },
      { status: 400 }
    );
  }

  let retried: number;
  try {
    // Cleared first: a run already going skips the event, and the next
    // minute's run sends it.
    retried = await retryMountNcs(
      getDatabaseClient(),
      companyId,
      [id],
      datetime.timestamp()
    );
  } catch (error) {
    logger.error("Failed to retry an issue's send to Mount", {
      companyId,
      issueId: id,
      error
    });
    return data({ error: "Failed to send the issue again" }, { status: 500 });
  }
  if (retried === 0) return data({ success: true, retried });
  try {
    await trigger("mount-nc-sync", { companyId });
  } catch (error) {
    logger.error("Failed to request a Mount NC run after a retry", {
      companyId,
      issueId: id,
      error
    });
  }
  return data({ success: true, retried });
}
