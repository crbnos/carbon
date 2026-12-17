// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

const logger = getLogger("erp", "integrations-mount-nc-retry");

export const config = {
  runtime: "nodejs"
};

/** POST — send one issue to Mount again after its send failed. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId } = await authorize(request, {
    "quality.issues": "Edit"
  });
  const { id } = params;
  if (!id) return data({ error: "Issue not found" }, { status: 404 });

  try {
    await trigger("mount-nc-sync", { companyId, retry: true, ncIds: [id] });
    return data({ success: true, message: "Sending to Mount again" });
  } catch (error) {
    logger.error("Failed to retry an issue's send to Mount", {
      companyId,
      issueId: id,
      error
    });
    return data({ error: "Failed to send the issue again" }, { status: 500 });
  }
}
