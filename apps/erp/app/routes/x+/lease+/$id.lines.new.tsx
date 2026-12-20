// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { leaseLineValidator } from "~/modules/purchasing/purchasing.models";
import { saveDraftLeaseLine } from "~/modules/purchasing/purchasing.service";
import { getDatabaseClient } from "~/services/database.server";
import { path, requestReferrer } from "~/utils/path";

/** Adds an asset to a Draft lease (the setup wizard's Add Asset) and cuts
 *  its payment rows from the lease's terms, in one transaction. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { companyId, userId } = await authorize(
    request,
    Permissions.Purchasing.Leases.Create
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const validation = await validator(leaseLineValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const back = requestReferrer(request) ?? path.to.leaseSetup(id, "assets");

  const { id: _id, leaseId: _leaseId, ...line } = validation.data;
  try {
    // Refuses a lease that is not a Draft.
    await saveDraftLeaseLine(getDatabaseClient(), {
      leaseId: id,
      companyId,
      userId,
      line
    });
  } catch (err) {
    throw redirect(
      back,
      await flash(
        request,
        error(err, "Failed to add the asset", {
          leaseId: id
        })
      )
    );
  }

  throw redirect(back, await flash(request, success("Added asset")));
}
