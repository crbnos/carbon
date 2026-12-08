// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";
import { purchaseOrderFinalizeValidator } from "~/modules/purchasing/purchasing.models";
import { path, requestReferrer } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(purchaseOrderFinalizeValidator).request(args, {
    params: ["orderId"]
  });
  if ("invalid" in input) return input.invalid;
  const { orderId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.purchasing.finalizePurchaseOrderAndNotify({
    ...input.data,
    purchaseOrderId: orderId,
    locale: getPreferenceHeaders(args.request).locale
  });
  // A Warn budget overrun finalizes, and adds the overrun to the flash.
  const budgetNote = result.data?.budgetWarning
    ? `. ${result.data.budgetWarning}`
    : "";
  return respond(args.request, result).redirect(
    requestReferrer(args.request) ?? path.to.purchaseOrder(orderId),
    {
      message: result.data?.needsApproval
        ? `Purchase order submitted for approval${budgetNote}`
        : `Purchase order finalized${budgetNote}`,
      onError: path.to.purchaseOrder(orderId)
    }
  );
}
