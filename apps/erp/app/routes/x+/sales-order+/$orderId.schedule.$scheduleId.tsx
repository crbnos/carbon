// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { deliveryScheduleFormValidator } from "~/modules/sales/sales.models";

/** Reschedule a delivery schedule. The dialog reads its holidays from the
 *  schedule route of the line (`path.to.salesOrderLineSchedule`). */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(deliveryScheduleFormValidator).request(args, {
    params: ["scheduleId"]
  });
  if ("invalid" in input) return input.invalid;
  const { frequency, startDate, endBy, endDate, rows, acknowledged } =
    input.data;
  const { api } = await authorize(args.request);
  const result = await api.sales.rescheduleSalesOrderDeliveries({
    deliveryScheduleId: input.params.scheduleId,
    frequency,
    startDate,
    endDate: endBy === "date" ? endDate : undefined,
    rows,
    acknowledged
  });
  // An error is toasted; the violation modal reads `violations`.
  if (result.data && "violations" in result.data) return result.data;
  return result;
}
