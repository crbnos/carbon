// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { path } from "~/utils/path";

/**
 * The reports hub lives inside the accounting module (with its sidebar);
 * this namespace only hosts the full-screen report pages.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  await authorize(request, Permissions.Accounting.Reporting.View);
  throw redirect(path.to.reports);
}

export const middleware = [redirectBeforeLoaders(loader)];
