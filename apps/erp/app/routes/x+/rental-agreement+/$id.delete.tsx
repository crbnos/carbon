// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(
    request,
    Permissions.Sales.RentalAgreements.Full
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const result = await api.sales.deleteRentalAgreement({
    rentalAgreementId: id
  });
  if (result.error) {
    return data({}, await flash(request, error(null, result.error.message)));
  }

  throw redirect(
    path.to.rentalAgreements,
    await flash(request, success("Deleted rental agreement"))
  );
}
