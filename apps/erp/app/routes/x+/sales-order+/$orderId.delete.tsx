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
import { deleteSalesOrder } from "~/modules/sales/sales.service";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client } = await authorize(
    request,
    Permissions.Sales.SalesOrders.Full
  );

  const { orderId } = params;
  if (!orderId) throw new Error("Could not find orderId");

  const salesOrderDelete = await deleteSalesOrder(client, orderId);

  if (salesOrderDelete.error) {
    return data(
      path.to.salesOrders,
      await flash(
        request,
        error(salesOrderDelete.error, "Failed to delete the sales order")
      )
    );
  }

  throw redirect(path.to.salesOrders);
}
