// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getMyActiveHelpCalls } from "@carbon/database/help-call";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

const logger = getLogger("mes", "help-call-mine");

/** The caller's own active help calls, which they may cancel. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(request, {});
  const calls = await getMyActiveHelpCalls(client, { companyId, userId });
  if (calls.error) {
    logger.error("Failed to load the operator's help calls", {
      companyId,
      error: calls.error
    });
    return data({ calls: [] as NonNullable<typeof calls.data> }, 500);
  }
  return { calls: calls.data };
}
