// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { type Company, seed, USER } from "@tests/helpers/company";
import { seedPlanningWeeks } from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { setPlanningWeekStartDay } from "~/modules/settings/settings.service";
import { getOrCreatePeriods } from "~/modules/shared/shared.service";

// 2298-03-06 is a Sunday: the weeks of a company on the default start day.
const FIRST_SUNDAY = "2298-03-06";

const forecast = (company: Company, periodIds: string[]) =>
  seed(company, (trx) =>
    trx
      .insertInto("demandProjection")
      .values(
        periodIds.map((periodId, i) => ({
          itemId: company.partId,
          locationId: company.locationId,
          periodId,
          forecastQuantity: 10 + i,
          companyId: company.companyId,
          createdBy: USER,
          updatedBy: USER
        }))
      )
      .execute()
  );

/** Each of the company's forecasts as its week's first day and quantity. */
const forecastWeeks = async (company: Company) =>
  (
    await company.db
      .selectFrom("demandProjection as dp")
      .innerJoin("period as p", "p.id", "dp.periodId")
      .select(["p.startDate", "dp.forecastQuantity"])
      .where("dp.companyId", "=", company.companyId)
      .where("p.startDate", ">=", "2298-01-01")
      .orderBy("p.startDate")
      .execute()
  ).map((row) => [String(row.startDate), Number(row.forecastQuantity)]);

const setStartDay = (company: Company, startDay: "Sunday" | "Monday") =>
  company.db.transaction().execute((trx) =>
    setPlanningWeekStartDay(trx, {
      companyId: company.companyId,
      userId: USER,
      startDay
    })
  );

test("a change of the planning week start moves each forecast to the week that shares six of its days", async ({
  company,
  otherCompany
}) => {
  const weeks = await seedPlanningWeeks(company, 2, FIRST_SUNDAY);
  await forecast(
    company,
    weeks.map((week) => week.id)
  );
  await forecast(
    otherCompany,
    weeks.map((week) => week.id)
  );
  const sundayWeeks = [
    ["2298-03-06", 10],
    ["2298-03-13", 11]
  ];

  expect(await setStartDay(company, "Monday")).toBe(true);
  expect(await forecastWeeks(company)).toEqual([
    ["2298-03-07", 10],
    ["2298-03-14", 11]
  ]);
  expect(await forecastWeeks(otherCompany)).toEqual(sundayWeeks);

  // The same day again moves nothing.
  expect(await setStartDay(company, "Monday")).toBe(false);
  expect(await forecastWeeks(company)).toEqual([
    ["2298-03-07", 10],
    ["2298-03-14", 11]
  ]);

  expect(await setStartDay(company, "Sunday")).toBe(true);
  expect(await forecastWeeks(company)).toEqual(sundayWeeks);
  const settings = await company.db
    .selectFrom("companySettings")
    .select("planningWeekStartDay")
    .where("id", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(settings.planningWeekStartDay).toBe("Sunday");
});

test("the planning weeks of a company on Monday weeks start on Monday", async ({
  company,
  otherCompany
}) => {
  // 2298-05-11 is a Wednesday.
  const today = parseDate("2298-05-11");
  await setStartDay(company, "Monday");

  const mondayWeeks = await getOrCreatePeriods(
    company.db,
    company.companyId,
    today,
    2
  );
  const sundayWeeks = await getOrCreatePeriods(
    otherCompany.db,
    otherCompany.companyId,
    today,
    2
  );

  expect(mondayWeeks.map((week) => [week.startDate, week.endDate])).toEqual([
    ["2298-05-09", "2298-05-15"],
    ["2298-05-16", "2298-05-22"]
  ]);
  expect(sundayWeeks.map((week) => [week.startDate, week.endDate])).toEqual([
    ["2298-05-08", "2298-05-14"],
    ["2298-05-15", "2298-05-21"]
  ]);
});
