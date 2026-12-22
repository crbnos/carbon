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
  deleteSalesReturnOrder,
  getSalesReturnOrder,
  getSalesReturnOrderLines
} from "~/modules/sales/sales.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.Returns.Full
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [salesReturnOrder, lines] = await Promise.all([
    getSalesReturnOrder(client, id),
    getSalesReturnOrderLines(client, id, companyId)
  ]);

  if (salesReturnOrder.error) {
    return data(
      {},
      await flash(
        request,
        error(salesReturnOrder.error, "Failed to load sales return order")
      )
    );
  }

  if (lines.error) {
    return data(
      {},
      await flash(
        request,
        error(lines.error, "Failed to load sales return order lines")
      )
    );
  }

  if (!["Draft", "Cancelled"].includes(salesReturnOrder.data?.status ?? "")) {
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

  if ((lines.data ?? []).some((line) => Number(line.quantityReceived) > 0)) {
    return data(
      {},
      await flash(
        request,
        error(null, "Cannot delete a return order with received quantity")
      )
    );
  }

  const salesReturnOrderDelete = await deleteSalesReturnOrder(client, id);

  if (salesReturnOrderDelete.error) {
    return data(
      {},
      await flash(
        request,
        error(
          salesReturnOrderDelete.error,
          "Failed to delete the sales return order"
        )
      )
    );
  }

  throw redirect(path.to.salesReturnOrders);
}
