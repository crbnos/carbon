// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  deleteRentalAgreement,
  getRentalAgreement
} from "~/modules/sales/sales.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(request, {
    "sales.rentalAgreements": "Full"
  });

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const agreement = await getRentalAgreement(client, id, companyId);
  if (agreement.error || agreement.data?.companyId !== companyId) {
    return data(
      {},
      await flash(request, error(agreement.error, "Rental agreement not found"))
    );
  }

  // An activated agreement has billing periods and possibly invoices — it is
  // cancelled or closed instead.
  if (agreement.data.status !== "Draft") {
    return data(
      {},
      await flash(
        request,
        error(
          null,
          "Only a Draft rental agreement can be deleted. Cancel it instead."
        )
      )
    );
  }

  const result = await deleteRentalAgreement(client, id, companyId);
  if (result.error) {
    return data(
      {},
      await flash(
        request,
        error(result.error, "Failed to delete rental agreement")
      )
    );
  }

  throw redirect(
    path.to.rentalAgreements,
    await flash(request, success("Deleted rental agreement"))
  );
}
