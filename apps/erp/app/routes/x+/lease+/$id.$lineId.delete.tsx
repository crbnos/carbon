// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deleteLeaseLine } from "~/modules/purchasing/purchasing.service";
import { path, requestReferrer } from "~/utils/path";

/** Removes an asset, with its payment rows, from a Draft lease. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Purchasing.Leases.Full
  );

  const { id, lineId } = params;
  if (!id) throw notFound("id not found");
  if (!lineId) throw notFound("lineId not found");

  const back = requestReferrer(request) ?? path.to.leaseSetup(id, "assets");

  // Refuses a lease that is not a Draft.
  const result = await deleteLeaseLine(client, {
    leaseId: id,
    leaseLineId: lineId,
    companyId
  });
  if (result.error) {
    throw redirect(
      back,
      await flash(
        request,
        error(result.error, "Failed to remove asset", {
          leaseId: id,
          leaseLineId: lineId
        })
      )
    );
  }

  throw redirect(
    back,
    await flash(request, success("Removed asset from the lease"))
  );
}
