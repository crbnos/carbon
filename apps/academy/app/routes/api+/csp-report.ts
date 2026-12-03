// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cspReportAction } from "@carbon/auth/middleware/security.server";
import type { ActionFunctionArgs } from "react-router";

/** Receives the report-only CSP violations browsers send to CSP_REPORT_PATH. */
export async function action({ request }: ActionFunctionArgs) {
  return cspReportAction(request);
}
