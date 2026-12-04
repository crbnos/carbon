// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sales orders use up the forecast that foresaw them, so a run plans for each
// customer once. How far an order reaches for forecast is the company's window.

import { parseDate, startOfWeek } from "@internationalized/date";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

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
