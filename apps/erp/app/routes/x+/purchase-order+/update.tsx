// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { updatePurchaseOrders } from "~/modules/purchasing/purchasing.server";
import { startBackgroundBulkAction } from "~/utils/table-jobs.server";

// The properties panel posts one field (`ids`, `field`, `value`); the orders
// table posts `field=delete` or `field=approve` for the selected rows, or
// `allMatching` in place of the ids for every matching row.
const form = z.object({
  ids: zfd.repeatableOfType(z.string()),
  field: z.union([
    z.literal("delete"),
    z.literal("approve"),
    updatePurchaseOrders.input.shape.field
  ]),
  value: z.string().optional(),
  allMatching: zfd.text(z.string().optional())
});

const BULK_ACTION_KEYS = {
  delete: "purchase-orders.delete",
  approve: "purchase-orders.approve"
} as const;

export async function action(args: ActionFunctionArgs) {
  const input = await validator(form).request(args);
  if ("invalid" in input) return input.invalid;
  const { ids, field, value, allMatching } = input.data;

  // Every matching row, or more selected rows than one request takes: the
  // background job runs the same service function and skips the rows it may
  // not act on.
  if (field === "delete" || field === "approve") {
    const started = await startBackgroundBulkAction(
      args.request,
      BULK_ACTION_KEYS[field],
      { allMatching, ids },
      {}
    );
    if (started) return started;
  }

  const { api } = await authorize(args.request);
  switch (field) {
    case "delete":
      return api.purchasing.deletePurchaseOrders({ purchaseOrderIds: ids });
    case "approve":
      return api.purchasing.approvePurchaseOrders({
        purchaseOrderIds: ids,
        locale: getPreferenceHeaders(args.request).locale
      });
    default:
      return api.purchasing.updatePurchaseOrders({
        ids,
        field,
        value: value || null
      });
  }
}
