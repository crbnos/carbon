// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { salesReturnOrderLineFormValidator } from "~/modules/sales/sales.models";
import { setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(salesReturnOrderLineFormValidator).request(
    args,
    {
      params: ["id"]
    }
  );
  if ("invalid" in input) return input.invalid;
  const orderId = input.params.id;
  const { api } = await authorize(args.request);
  const result = await api.sales.createReturnOrderLine({
    ...input.data,
    // The URL order, not the form's copy.
    salesReturnOrderId: orderId,
    customFields: input.formData
      ? setCustomFields(input.formData, { isCreate: true })
      : undefined
  });
  if (!result.data) {
    return respond(args.request, result).redirect(
      path.to.salesReturnOrderDetails(orderId),
      { message: "" }
    );
  }
  throw redirect(
    path.to.salesReturnOrderLine(orderId, result.data.salesReturnOrderLineId)
  );
}
