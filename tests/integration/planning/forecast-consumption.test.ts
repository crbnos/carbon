// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sales orders use up the forecast that foresaw them, so a run plans for each
// customer once. How far an order reaches for forecast is the company's window.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { parseDate, startOfWeek } from "@internationalized/date";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { updatePlanningSettings } from "~/modules/settings/settings.server";

type Client = Parameters<typeof runMrp>[0];

const FORECAST_ENTERED = "2026-01-05T09:00:00+00:00";

const run = (company: Company, client: Client) =>
  runMrp(client, company.db, {
    type: "company",
    id: company.companyId,
    companyId: company.companyId,
    userId: USER,
    trigger: "Manual"
  });

/** The first day of the week `offset` weeks after this one. */
const weekStart = (company: Company, offset: number) =>
  startOfWeek(parseDate(company.today), "en-US")
    .add({ weeks: offset })
    .toString();

/** Forecasts of the part: how many, by week from this one. */
async function forecast(
  company: Company,
  client: Client,
  quantityByWeek: Record<number, number>
) {
  // A run makes the weeks it plans.
  await run(company, client);
  const weeks = await company.db
    .selectFrom("period")
    .select(["id", "startDate"])
    .where("periodType", "=", "Week")
    .execute();
  await company.db
    .insertInto("demandProjection")
    .values(
      Object.entries(quantityByWeek).map(([offset, forecastQuantity]) => ({
        itemId: company.partId,
        locationId: company.locationId,
        periodId: weeks.find(
          (week) => week.startDate === weekStart(company, Number(offset))
        )!.id,
        forecastQuantity,
        companyId: company.companyId,
        createdBy: USER,
        updatedBy: USER,
        updatedAt: FORECAST_ENTERED
      }))
    )
    .execute();
}

/** An order to ship, promised on the first day of each week: how many, by week
 *  from this one. */
async function order(company: Company, quantityByWeek: Record<number, number>) {
  const salesOrderId = `${company.prefix}-so`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Ship",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values(
        Object.entries(quantityByWeek).map(([offset, saleQuantity]) => ({
          salesOrderId,
          salesOrderLineType: "Part" as const,
          itemId: company.partId,
          saleQuantity,
          unitPrice: 25,
          methodType: "Pull from Inventory" as const,
          unitOfMeasureCode: "EA",
          promisedDate: weekStart(company, Number(offset)),
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
}

const setWindow = (company: Company, backward: number, forward: number) =>
  company.db
    .updateTable("companySettings")
    .set({
      forecastConsumptionBackwardPeriods: backward,
      forecastConsumptionForwardPeriods: forward
    })
    .where("id", "=", company.companyId)
    .execute();

/** How much of each forecast the orders have used up, the first week's first. */
const consumed = async (company: Company) =>
  (
    await company.db
      .selectFrom("demandProjection as forecast")
      .innerJoin("period", "period.id", "forecast.periodId")
      .select("forecast.consumedQuantity")
      .where("forecast.companyId", "=", company.companyId)
      .orderBy("period.startDate")
      .execute()
  ).map((row) => row.consumedQuantity);

/** What the plan is to buy, over every week. */
const planned = async (company: Company) =>
  (
    await company.db
      .selectFrom("plannedOrder")
      .select("quantity")
      .where("companyId", "=", company.companyId)
      .execute()
  ).reduce((sum, row) => sum + row.quantity, 0);

test("an order uses its own week's forecast, then the weeks before it, then the next one", async ({
  client,
  company
}) => {
  await forecast(company, client, { 1: 20, 3: 30, 8: 10 });
  await order(company, { 2: 30, 5: 30, 8: 30 });

  await run(company, client);

  // Of week 2's 30, 20 come off week 1 and 10 off week 3; week 5's order finds
  // week 3's last 20, and week 8's the 10 of its own week.
  expect(await consumed(company)).toEqual([20, 30, 10]);
  // No forecast is left: the 90 ordered.
  expect(await planned(company)).toBe(90);
});

test("the company's window is how far an order reaches, and the next run follows a change of it", async ({
  client,
  company
}) => {
  await forecast(company, client, { 1: 20, 3: 30, 8: 10 });
  await order(company, { 2: 30, 5: 30, 8: 30 });

  await setWindow(company, 0, 0);
  await run(company, client);
  expect(await consumed(company)).toEqual([0, 0, 10]);
  // The 90 ordered, and the 50 of forecast that no order reached.
  expect(await planned(company)).toBe(140);

  await setWindow(company, 1, 0);
  await run(company, client);
  expect(await consumed(company)).toEqual([20, 0, 10]);

  await setWindow(company, 0, 1);
  await run(company, client);
  expect(await consumed(company)).toEqual([0, 30, 10]);

  await setWindow(company, 4, 1);
  await run(company, client);
  expect(await consumed(company)).toEqual([20, 30, 10]);
  expect(await planned(company)).toBe(90);
});

test("a late order uses up no forecast, and one promised this week does", async ({
  client,
  company,
  otherCompany
}) => {
  await forecast(company, client, { 0: 25 });
  await order(company, { [-1]: 10 });
  await forecast(otherCompany, client, { 0: 25 });
  await order(otherCompany, { 0: 10 });

  await run(company, client);
  await run(otherCompany, client);

  expect(await consumed(company)).toEqual([0]);
  expect(await planned(company)).toBe(35);
  expect(await consumed(otherCompany)).toEqual([10]);
  expect(await planned(otherCompany)).toBe(25);
});

test("a forecast stays as its planner last changed it when orders use it up", async ({
  client,
  company,
  db
}) => {
  await forecast(company, client, { 1: 20 });
  await order(company, { 1: 5 });

  await run(company, client);

  expect(await consumed(company)).toEqual([5]);
  expect(
    await db
      .selectFrom("demandProjection")
      .select(["forecastQuantity", "updatedBy"])
      .where("companyId", "=", company.companyId)
      .where("updatedAt", "=", FORECAST_ENTERED)
      .execute()
  ).toEqual([{ forecastQuantity: 20, updatedBy: USER }]);
});

/** The part's planning at its location, as Maximum Quantity. */
const maximumQuantity = (
  company: Company,
  levels: { reorderPoint: number; maximumInventoryQuantity?: number } = {
    reorderPoint: 0
  }
) =>
  seedBatch(company, (trx) =>
    trx
      .updateTable("itemPlanning")
      .set({ reorderingPolicy: "Maximum Quantity", ...levels })
      .where("companyId", "=", company.companyId)
      .where("locationId", "=", company.locationId)
      .where("itemId", "=", company.partId)
      .execute()
  );

/** The part's row on the purchasing worklist, over its first ten weeks. */
async function purchasingRow(company: Company) {
  const weeks = await company.db
    .selectFrom("period")
    .select("id")
    .where("periodType", "=", "Week")
    .where("startDate", ">=", weekStart(company, 0))
    .orderBy("startDate")
    .limit(10)
    .execute();
  const { rows } = await sql<Record<string, unknown>>`
    SELECT "quantityToOrder", week1, week2, week3, week4, week5,
           week6, week7, week8, week9, week10
    FROM get_purchasing_planning(
      ${company.companyId}, ${company.locationId},
      ${weeks.map((week) => week.id)}::text[]
    )
    WHERE id = ${company.partId}
  `.execute(company.db);
  return rows;
}

test("a Maximum Quantity item plans from its orders, not its forecast, and still uses the forecast up", async ({
  client,
  company,
  otherCompany
}) => {
  // The same order at both; only one of them forecasts the part.
  await forecast(company, client, { 1: 20, 3: 30 });
  await maximumQuantity(company);
  await order(company, { 3: 10 });
  await run(otherCompany, client);
  await maximumQuantity(otherCompany);
  await order(otherCompany, { 3: 10 });

  await run(company, client);
  await run(otherCompany, client);

  // The order still uses up its week's forecast, which stays saved.
  expect(await consumed(company)).toEqual([0, 10]);
  // Only the order is bought: none of the 40 left of the forecast.
  expect(await planned(company)).toBe(10);
  expect(await planned(company)).toBe(await planned(otherCompany));
  // The worklist shows the numbers the run planned with.
  expect(await purchasingRow(company)).toEqual(
    await purchasingRow(otherCompany)
  );
});

/** Turns planning from stock levels on or off, as Settings → Planning does:
 *  returns the MRP runs the save queued for the company so far. */
const planFromStock = async (
  ctx: ServiceContext,
  company: Company,
  enabled: boolean
) => {
  const result = await updatePlanningSettings(ctx, {
    planReorderPointItemsFromStock: enabled
  });
  expect(result).toBeOk();
  return receivedEvents({ companyId: company.companyId }).filter(
    ({ name }) => name === "carbon/mrp.requested"
  ).length;
};

/** The part's Order actions on the worklist: how many, the first week's first. */
const orderActions = async (company: Company) =>
  (
    await company.db
      .selectFrom("planningAction as action")
      .innerJoin("period", "period.id", "action.periodId")
      .select("action.suggestedQuantity")
      .where("action.companyId", "=", company.companyId)
      .where("action.itemId", "=", company.partId)
      .where("action.type", "=", "Order")
      .orderBy("period.startDate")
      .execute()
  ).map((row) => row.suggestedQuantity);

test("a company planning from stock levels buys a Maximum Quantity item to its maximum, whatever it has sold", async ({
  as,
  client,
  company,
  otherCompany
}) => {
  // Reorder point 2, maximum 8, none on hand. Only the company has sold 10
  // in week 3, and only it plans from stock levels.
  await maximumQuantity(company, {
    reorderPoint: 2,
    maximumInventoryQuantity: 8
  });
  await order(company, { 3: 10 });
  await maximumQuantity(otherCompany, {
    reorderPoint: 2,
    maximumInventoryQuantity: 8
  });
  // Saving it queues a re-plan, run here as the job would run it.
  const admin = as.employee({ "settings.planning": "all" });
  expect(await planFromStock(admin, company, true)).toBe(1);
  await run(company, client);
  await run(otherCompany, client);

  // Stock 0 is under the reorder point: buy 8 to the maximum, and nothing
  // for the sale, as if it were not there.
  expect(await planned(company)).toBe(8);
  expect(await orderActions(company)).toEqual([8]);
  expect(await planned(company)).toBe(await planned(otherCompany));
  expect(await purchasingRow(company)).toEqual(
    await purchasingRow(otherCompany)
  );
  // The sale is still on record as the part's demand.
  expect(
    await company.db
      .selectFrom("demandActual")
      .select("actualQuantity")
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.partId)
      .execute()
  ).toEqual([{ actualQuantity: 10 }]);

  // Switched back, the next run buys for the sale again: 8 now, and in week
  // 3 the sale takes stock to 8 - 10 = -2, so 10 more fill it to the maximum.
  expect(await planFromStock(admin, company, false)).toBe(2);
  await run(company, client);
  expect(await planned(company)).toBe(18);
  expect(await purchasingRow(company)).not.toEqual(
    await purchasingRow(otherCompany)
  );
});
