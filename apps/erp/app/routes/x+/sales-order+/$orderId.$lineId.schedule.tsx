// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getHolidayDates } from "~/modules/production/production.service";
import { deliveryScheduleFormValidator } from "~/modules/sales/sales.models";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";

/** The holidays the Schedule deliveries dialog moves deliveries off, from the
 *  company's today for as far ahead as a schedule usually runs. The
 *  reschedule dialog reads them here too. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Sales.SalesOrders.Create
  );
  const today = datetime.today(await getCompanyTimeZone(client, companyId));
  const holidays = await getHolidayDates(client, companyId, {
    from: today.toString(),
    to: today.add({ years: 2 }).toString()
  });
  // The dates still skip weekends without them: the dialog says so rather
  // than failing to open.
  return {
    holidays: [...holidays.data],
    holidaysFailed: holidays.error !== null
  };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(deliveryScheduleFormValidator).request(args, {
    params: ["lineId"]
  });
  if ("invalid" in input) return input.invalid;
  const { frequency, startDate, endBy, endDate, rows, acknowledged } =
    input.data;
  const { api } = await authorize(args.request);
  const result = await api.sales.scheduleSalesOrderLineDeliveries({
    salesOrderLineId: input.params.lineId,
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
