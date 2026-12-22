// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { purchaseOrderLinesMoveValidator } from "~/modules/purchasing/purchasing.models";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Purchasing.PurchaseOrders.View
  );
  if (!params.orderId) throw new Error("Could not find orderId");
  return api.purchasing.getOutsideProcessingMoveTargets({
    purchaseOrderId: params.orderId
  });
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(purchaseOrderLinesMoveValidator).request(args, {
    params: ["orderId"]
  });
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  return api.purchasing.movePurchaseOrderLines({
    purchaseOrderId: input.params.orderId,
    lineIds: input.data.lineIds,
    targetPurchaseOrderId: input.data.targetPurchaseOrderId || undefined
  });
}
