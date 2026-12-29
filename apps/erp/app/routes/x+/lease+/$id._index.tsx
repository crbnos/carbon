// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { draftLeaseSetupPath } from "~/modules/purchasing/purchasing.service";
import { path } from "~/utils/path";

/** Opening a lease: a Draft continues its setup, anything else shows its
 *  page. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, permissions } = await authorize(
    request,
    Permissions.Purchasing.Leases.View
  );
  const { id } = params;
  if (!id) throw new Error("Could not find id");
  throw redirect(
    (await draftLeaseSetupPath(client, { companyId, permissions, id })) ??
      path.to.leaseDetails(id)
  );
}

export const middleware = [redirectBeforeLoaders(loader)];
