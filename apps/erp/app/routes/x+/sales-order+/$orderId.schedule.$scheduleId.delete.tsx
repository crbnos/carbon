// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { path, requestReferrer } from "~/utils/path";

/** Unschedule: the delivery lines stay on the order as ordinary lines. */
export async function action(args: ActionFunctionArgs) {
  const input = await validator().request(args, {
    params: ["orderId", "scheduleId"]
  });
  if ("invalid" in input) return input.invalid;
  const { orderId, scheduleId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.sales.deleteSalesOrderDeliverySchedule({
    deliveryScheduleId: scheduleId
  });
  const back =
    requestReferrer(args.request) ?? path.to.salesOrderDetails(orderId);
  return respond(args.request, result).redirect(back, {
    message: "Deliveries unscheduled",
    onError: back
  });
}
