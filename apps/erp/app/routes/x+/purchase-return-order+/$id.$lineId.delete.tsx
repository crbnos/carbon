// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { isPurchaseReturnOrderLocked } from "~/modules/purchasing/purchasing.models";
import {
  deletePurchaseReturnOrderLine,
  getPurchaseReturnOrder,
  getPurchaseReturnOrderLine
} from "~/modules/purchasing/purchasing.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id: orderId, lineId } = params;
  if (!orderId) throw notFound("Could not find orderId");
  if (!lineId) throw notFound("Could not find lineId");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Purchasing.Returns.View
  );

  const [purchaseReturnOrder, line] = await Promise.all([
    getPurchaseReturnOrder(viewClient, orderId),
    getPurchaseReturnOrderLine(viewClient, lineId)
  ]);

  await requireUnlocked({
    request,
    isLocked: isPurchaseReturnOrderLocked(purchaseReturnOrder.data?.status),
    redirectTo: path.to.purchaseReturnOrder(orderId),
    message: "Cannot delete lines on a completed or cancelled return order."
  });

  // The lock guard checked the URL's order — the line must belong to it,
  // and a missing line must not fall through to the delete.
  if (!line.data || line.data.purchaseReturnOrderId !== orderId) {
    throw redirect(
      requestReferrer(request) ?? path.to.purchaseReturnOrder(orderId),
      await flash(
        request,
        error(null, "This line does not belong to this return order")
      )
    );
  }

  if (Number(line.data?.quantityShipped) > 0) {
    throw redirect(
      requestReferrer(request) ?? path.to.purchaseReturnOrder(orderId),
      await flash(
        request,
        error(null, "Cannot delete a line with shipped quantity")
      )
    );
  }

  const { client } = await authorize(
    request,
    Permissions.Purchasing.Returns.Full
  );

  const { error: deleteLineError } = await deletePurchaseReturnOrderLine(
    client,
    lineId
  );
  if (deleteLineError) {
    throw redirect(
      requestReferrer(request) ?? path.to.purchaseReturnOrder(orderId),
      await flash(
        request,
        error(deleteLineError, "Failed to delete return order line")
      )
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.purchaseReturnOrder(orderId),
    await flash(request, success("Successfully deleted return order line"))
  );
}
