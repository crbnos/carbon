// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deleteLeasePayment } from "~/modules/purchasing/purchasing.service";
import { path, requestReferrer } from "~/utils/path";

/** Deletes a payment row of a Draft lease. `deleteLeasePayment` refuses a
 *  lease that is not a Draft, and a row that is not on this lease. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Purchasing.Leases.Full
  );

  const { id, paymentId } = params;
  if (!id) throw notFound("id not found");
  if (!paymentId) throw notFound("paymentId not found");

  const back = requestReferrer(request) ?? path.to.leaseDetails(id);

  const result = await deleteLeasePayment(client, {
    leaseId: id,
    paymentId,
    companyId
  });
  if (result.error) {
    throw redirect(
      back,
      await flash(
        request,
        error(result.error, "Failed to delete payment", {
          leaseId: id,
          paymentId
        })
      )
    );
  }

  throw redirect(back, await flash(request, success("Deleted payment")));
}
