// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { salesReturnOrderDispositionValidator } from "~/modules/sales/sales.models";
import { path, requestReferrer } from "~/utils/path";

/**
 * Set an RMA line's disposition from the picker. Scrap and Rework are not
 * among the picker's: they escalate the line to an Issue (`$id.$lineId.issue`).
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(salesReturnOrderDispositionValidator).request(
    args,
    { params: ["id", "lineId"] }
  );
  if ("invalid" in input) return input.invalid;
  const { id, lineId } = input.params;
  const { api } = await authorize(args.request);

  const result = await api.sales.setSalesReturnOrderLineDisposition({
    lineId,
    disposition: input.data.disposition
  });

  return respond(args.request, result).redirect(
    requestReferrer(args.request) ?? path.to.salesReturnOrderLine(id, lineId),
    { message: "Disposition updated" }
  );
}
