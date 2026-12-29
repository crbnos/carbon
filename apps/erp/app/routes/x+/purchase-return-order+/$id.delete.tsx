// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  deletePurchaseReturnOrder,
  getPurchaseReturnOrder,
  getPurchaseReturnOrderLines
} from "~/modules/purchasing/purchasing.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Purchasing.Returns.Full
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [purchaseReturnOrder, lines] = await Promise.all([
    getPurchaseReturnOrder(client, id),
    getPurchaseReturnOrderLines(client, id, companyId)
  ]);

  if (purchaseReturnOrder.error) {
    return data(
      {},
      await flash(
        request,
        error(purchaseReturnOrder.error, "Failed to load purchase return order")
      )
    );
  }

  if (lines.error) {
    return data(
      {},
      await flash(
        request,
        error(lines.error, "Failed to load purchase return order lines")
      )
    );
  }

  if (
    !["Draft", "Cancelled"].includes(purchaseReturnOrder.data?.status ?? "")
  ) {
    return data(
      {},
      await flash(
        request,
        error(
          null,
          "Only draft or cancelled return orders can be deleted. Cancel the order first."
        )
      )
    );
  }

  if ((lines.data ?? []).some((line) => Number(line.quantityShipped) > 0)) {
    return data(
      {},
      await flash(
        request,
        error(null, "Cannot delete a return order with shipped quantity")
      )
    );
  }

  const purchaseReturnOrderDelete = await deletePurchaseReturnOrder(client, id);

  if (purchaseReturnOrderDelete.error) {
    return data(
      {},
      await flash(
        request,
        error(
          purchaseReturnOrderDelete.error,
          "Failed to delete the purchase return order"
        )
      )
    );
  }

  throw redirect(path.to.purchaseReturnOrders);
}
