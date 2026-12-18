// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { path, requestReferrer } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, { params: ["id", "lineId"] });
  if ("invalid" in input) return input.invalid;
  const { id, lineId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.sales.deliverRentalUnit({
    rentalAgreementId: id,
    rentalAgreementLineId: lineId
  });
  if (!result.data) {
    return respond(args.request, result).redirect(
      requestReferrer(args.request) ?? path.to.rentalAgreementDetails(id),
      { message: "" }
    );
  }
  throw redirect(path.to.shipmentDetails(result.data.shipmentId));
}
