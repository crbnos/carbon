// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { ActionFunctionArgs } from "react-router";
import { savePartialIdTags } from "#/services/partial-id-tags.server";

/**
 * Saves the partial ID tags of one log, after the quantity is logged, and
 * queues their print jobs.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // Any employee: an operator without the Jobs page tags what they log. The
  // save checks the operation, then inserts as the system (no API caller
  // writes a tag), scoped to the company and in the operator's name.
  const { client, companyId, userId } = await authorize(request, {});
  return savePartialIdTags(
    { client, serviceRole: getCarbonServiceRole() },
    { request, companyId, userId }
  );
}
