// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, notFound, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { isSalesReturnOrderLocked } from "~/modules/sales/sales.models";
import {
  deleteSalesReturnOrderLine,
  getSalesReturnOrder,
  getSalesReturnOrderLine
} from "~/modules/sales/sales.service";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path, requestReferrer } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id: orderId, lineId } = params;
  if (!orderId) throw notFound("Could not find orderId");
  if (!lineId) throw notFound("Could not find lineId");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Sales.Returns.View
  );

  const [salesReturnOrder, line] = await Promise.all([
    getSalesReturnOrder(viewClient, orderId),
    getSalesReturnOrderLine(viewClient, lineId)
  ]);

  await requireUnlocked({
    request,
    isLocked: isSalesReturnOrderLocked(salesReturnOrder.data?.status),
    redirectTo: path.to.salesReturnOrder(orderId),
    message: "Cannot delete lines on a completed or cancelled return order."
  });

  // The lock guard checked the URL's order — the line must belong to it,
  // and a missing line must not fall through to the delete.
  if (!line.data || line.data.salesReturnOrderId !== orderId) {
    throw redirect(
      requestReferrer(request) ?? path.to.salesReturnOrder(orderId),
      await flash(
        request,
        error(null, "This line does not belong to this return order")
      )
    );
  }

  if (Number(line.data?.quantityReceived) > 0) {
    throw redirect(
      requestReferrer(request) ?? path.to.salesReturnOrder(orderId),
      await flash(
        request,
        error(null, "Cannot delete a line with received quantity")
      )
    );
  }

  const { client } = await authorize(request, Permissions.Sales.Returns.Full);

  const { error: deleteLineError } = await deleteSalesReturnOrderLine(
    client,
    lineId
  );
  if (deleteLineError) {
    throw redirect(
      requestReferrer(request) ?? path.to.salesReturnOrder(orderId),
      await flash(
        request,
        error(deleteLineError, "Failed to delete return order line")
      )
    );
  }

  throw redirect(
    requestReferrer(request) ?? path.to.salesReturnOrder(orderId),
    await flash(request, success("Successfully deleted return order line"))
  );
}
