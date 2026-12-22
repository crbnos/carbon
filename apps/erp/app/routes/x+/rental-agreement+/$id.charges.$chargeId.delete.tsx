// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { deleteRentalAgreementCharge } from "~/modules/sales/sales.service";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.RentalAgreements.Full
  );

  const { id, chargeId } = params;
  if (!id) throw notFound("id not found");
  if (!chargeId) throw notFound("chargeId not found");

  // The charge must sit on a line of the URL's agreement.
  const charge = await client
    .from("rentalAgreementCharge")
    .select(
      "id, salesInvoiceLineId, rentalAgreementLine!inner(rentalAgreementId)"
    )
    .eq("id", chargeId)
    .eq("companyId", companyId)
    .eq("rentalAgreementLine.rentalAgreementId", id)
    .maybeSingle();

  if (charge.error || !charge.data) {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(
        request,
        error(charge.error, "This charge does not belong to this agreement")
      )
    );
  }

  if (charge.data.salesInvoiceLineId) {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(
        request,
        error(
          null,
          "The charge is on an invoice. Delete or void the invoice first."
        )
      )
    );
  }

  const result = await deleteRentalAgreementCharge(client, chargeId, companyId);
  if (result.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(request, error(result.error, "Failed to delete charge"))
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
    await flash(request, success("Deleted charge"))
  );
}
