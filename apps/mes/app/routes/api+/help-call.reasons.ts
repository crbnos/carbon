// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getHelpCallReasonsForScreen } from "@carbon/database/help-call";
import { getLogger } from "@carbon/logger";
import { cachedClientLoader, RefreshRate } from "@carbon/query/cache";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

const logger = getLogger("mes", "help-call-reasons");

/** The tiles of the help sheet: the company's active reasons, in order. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {});
  const reasons = await getHelpCallReasonsForScreen(client, { companyId });
  if (reasons.error) {
    logger.error("Failed to load the help call reasons", {
      companyId,
      error: reasons.error
    });
    return data({ reasons: [] as NonNullable<typeof reasons.data> }, 500);
  }
  return { reasons: reasons.data };
}

/** Reasons change in settings, rarely: the sheet opens without a request. */
export const clientLoader = cachedClientLoader<typeof loader>({
  staleTime: RefreshRate.Medium
});
