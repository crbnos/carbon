// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The planning grids read the planned orders of the rows a bulk Make / Order
// sizes. PostgREST answers at most 1000 rows a request (`max_rows`), so each
// read must page past it.

import type { KyselyDatabase } from "@carbon/database/client";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { type PlanningWeek, seedPlanningWeeks } from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";
import {
  getDrawerPlannedOrders,
  getRowPlannedOrders
} from "~/modules/production/production.utils";

type Row = Partial<Insertable<KyselyDatabase["plannedOrder"]>>;

/** `count` Planned Make orders of the part at the company's location in
 *  `week`, ids `{prefix}-{key}-{n}`. */
async function plannedOrders(
  f: Company,
  week: PlanningWeek,
  key: string,
  count: number,
  row: Row = {}
) {
  const ids = Array.from(
    { length: count },
    (_, n) => `${f.prefix}-${key}-${n}`
  );
  await seedBatch(f, (trx) =>
    trx
      .insertInto("plannedOrder")
      .values(
        ids.map((id, n) => ({
          id,
          itemId: f.partId,
          locationId: f.locationId,
          planningSegmentId: "",
          orderType: "Make" as const,
          status: "Planned" as const,
          quantity: 1,
          dueDate: week.endDate,
          releaseDate: week.startDate,
          periodId: week.id,
          splitIndex: n,
          createdBy: USER,
          companyId: f.companyId,
          ...row
        }))
      )
      .execute()
  );
  return ids;
}

test("the rows' planned orders are read past one response page", async ({
  client,
  company
}) => {
  const [week] = await seedPlanningWeeks(company, 1, "2088-01-05");
  const read = [
    ...(await plannedOrders(company, week!, "part", 1050)),
    ...(await plannedOrders(company, week!, "assembly", 30, {
      itemId: company.assemblyId
    }))
  ];
  // Not the read's: another location, a Buy order.
  await plannedOrders(company, week!, "elsewhere", 1, {
    locationId: company.otherLocationId
  });
  await plannedOrders(company, week!, "buy", 1, { orderType: "Buy" });

  const orders = await getRowPlannedOrders(client, {
    companyId: company.companyId,
    locationId: company.locationId,
    orderType: "Make",
    itemIds: [company.partId, company.assemblyId]
  });

  expect(orders.error).toBeNull();
  expect(orders.data?.map((order) => order.id).sort()).toEqual(read.sort());
});

test("the drawer's planned orders of an item are read past one response page, by due date", async ({
  client,
  company
}) => {
  const [week] = await seedPlanningWeeks(company, 1, "2088-03-01");
  await plannedOrders(company, week!, "later", 1001);
  const [first] = await plannedOrders(company, week!, "first", 1, {
    dueDate: week!.startDate,
    splitIndex: 5000
  });

  const orders = await getDrawerPlannedOrders(client, {
    companyId: company.companyId,
    itemId: company.partId,
    locationId: company.locationId,
    orderType: "Make"
  });

  expect(orders.error).toBeNull();
  expect([orders.data?.length, orders.data?.[0]?.id]).toEqual([1002, first]);
});
