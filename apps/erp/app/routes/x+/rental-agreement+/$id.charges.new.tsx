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
import { rentalAgreementChargeValidator } from "~/modules/sales/sales.models";
import {
  getRentalAgreement,
  getRentalAgreementLine,
  upsertRentalAgreementCharge
} from "~/modules/sales/sales.service";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.RentalAgreements.Create
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const formData = await request.formData();
  const validation = await validator(rentalAgreementChargeValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...charge } = validation.data;

  const [agreement, line] = await Promise.all([
    getRentalAgreement(client, id, companyId),
    getRentalAgreementLine(client, charge.rentalAgreementLineId, companyId)
  ]);
  if (
    agreement.error ||
    agreement.data?.companyId !== companyId ||
    line.error ||
    line.data.rentalAgreementId !== id
  ) {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(
        request,
        error(null, "The unit does not belong to this rental agreement")
      )
    );
  }
  if (agreement.data.status !== "Draft" && agreement.data.status !== "Active") {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(
        request,
        error(null, "Charges can only be added to an open rental agreement")
      )
    );
  }

  const insert = await upsertRentalAgreementCharge(client, {
    ...charge,
    companyId,
    createdBy: userId
  });

  if (insert.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
      await flash(request, error(insert.error, "Failed to add charge"))
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.rentalAgreementDetails(id),
    await flash(request, success("Added charge"))
  );
}
