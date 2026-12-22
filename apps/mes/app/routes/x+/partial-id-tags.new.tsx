// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { savePartialIdTags } from "#/services/partial-id-tags.server";

/**
 * Saves the partial ID tags of one log, after the quantity is logged, and
 * queues their print jobs. The operator's own client: the partialIdTag RLS
 * policy lets any employee tag what they log.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  // Any employee: an operator without the Jobs page tags what they log; RLS
  // checks the author, the status and every reference.
  const { client, companyId, userId } = await authorize(request, {});
  return savePartialIdTags(client, { request, companyId, userId });
}
