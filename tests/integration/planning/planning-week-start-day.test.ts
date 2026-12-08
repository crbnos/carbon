// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company's planning weeks start on its own day, while `period` holds every
// company's weeks side by side. 2296 is this file's year; the MRP case plans
// from today.

import { getDayOfWeek, parseDate } from "@internationalized/date";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import { type Company, seed, USER } from "@tests/helpers/company";
import {
  seedJob,
  seedPlannedOrder,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import {
  convertPlannedOrdersForActions,
  PlannedOrderOutsideHorizonError,
  updatePlannedOrders
} from "~/modules/production/production.service";
import { setPlanningWeekStartDay } from "~/modules/settings/settings.service";
import { getOrCreatePeriods } from "~/modules/shared/shared.service";

// 2296-03-01 is a Sunday: the weeks of a company on the default start day.
const FIRST_SUNDAY = "2296-03-01";

const forecast = (
  company: Company,
  periodIds: string[],
  quantity = (i: number) => 10 + i
) =>
  seed(company, (trx) =>
    trx
      .insertInto("demandProjection")
      .values(
        periodIds.map((periodId, i) => ({
          itemId: company.partId,
          locationId: company.locationId,
          periodId,
          forecastQuantity: quantity(i),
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
      .where("p.startDate", ">=", "2296-01-01")
      .where("p.startDate", "<", "2297-01-01")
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

const periodOf = async (f: Company, plannedOrderId: string) =>
  (
    await f.db
      .selectFrom("plannedOrder")
      .select("periodId")
      .where("id", "=", plannedOrderId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).periodId;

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
    ["2296-03-01", 10],
    ["2296-03-08", 11]
  ];

  expect(await setStartDay(company, "Monday")).toBe(true);
  expect(await forecastWeeks(company)).toEqual([
    ["2296-03-02", 10],
    ["2296-03-09", 11]
  ]);
  expect(await forecastWeeks(otherCompany)).toEqual(sundayWeeks);

  // The same day again moves nothing.
  expect(await setStartDay(company, "Monday")).toBe(false);
  expect(await forecastWeeks(company)).toEqual([
    ["2296-03-02", 10],
    ["2296-03-09", 11]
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

// A save that read the weeks before a change commits after it, on an old-day
// week beside the moved forecast. The next change must not fail on the key.
test("a forecast already on its new week is kept, and the one that would move onto it is dropped", async ({
  company
}) => {
  const [sunday] = await seedPlanningWeeks(company, 1, "2296-09-06");
  const [monday] = await seedPlanningWeeks(company, 1, "2296-09-07");
  await forecast(company, [sunday!.id], () => 10);
  await forecast(company, [monday!.id], () => 99);

  expect(await setStartDay(company, "Monday")).toBe(true);
  expect(await forecastWeeks(company)).toEqual([["2296-09-07", 99]]);
  expect(await setStartDay(company, "Sunday")).toBe(true);
  expect(await forecastWeeks(company)).toEqual([["2296-09-06", 99]]);
});

// MRP reads and zeroes only the actuals of its own weeks, and Inventory sums
// every actual: one left on an old week is counted beside its new one.
test("a change of the planning week start drops the company's actuals on the old weeks", async ({
  company,
  otherCompany
}) => {
  const weeks = await seedPlanningWeeks(company, 2, "2296-08-02");
  const actuals = (f: Company) =>
    seed(f, async (trx) => {
      const rows = weeks.map((week) => ({
        itemId: f.partId,
        locationId: f.locationId,
        periodId: week.id,
        actualQuantity: 5,
        companyId: f.companyId,
        createdBy: USER,
        updatedBy: USER
      }));
      await trx
        .insertInto("demandActual")
        .values(rows.map((row) => ({ ...row, sourceType: "Sales Order" })))
        .execute();
      await trx
        .insertInto("supplyActual")
        .values(rows.map((row) => ({ ...row, sourceType: "Purchase Order" })))
        .execute();
    });
  await actuals(company);
  await actuals(otherCompany);
  const count = async (f: Company) =>
    Promise.all(
      (["demandActual", "supplyActual"] as const).map(
        async (table) =>
          (
            await f.db
              .selectFrom(table)
              .select("periodId")
              .where("companyId", "=", f.companyId)
              .where(
                "periodId",
                "in",
                weeks.map((week) => week.id)
              )
              .execute()
          ).length
      )
    );

  await setStartDay(company, "Monday");

  expect(await count(company)).toEqual([0, 0]);
  expect(await count(otherCompany)).toEqual([2, 2]);
});

test("the planning weeks of a company on Monday weeks start on Monday", async ({
  company,
  otherCompany
}) => {
  // 2296-05-06 is a Wednesday.
  const today = parseDate("2296-05-06");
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
    ["2296-05-04", "2296-05-10"],
    ["2296-05-11", "2296-05-17"]
  ]);
  expect(sundayWeeks.map((week) => [week.startDate, week.endDate])).toEqual([
    ["2296-05-03", "2296-05-09"],
    ["2296-05-10", "2296-05-16"]
  ]);
});

test("a planned order moved to a date both week grids hold takes its company's week", async ({
  company,
  otherCompany
}) => {
  // 2296-06-07 is a Sunday; 2296-06-17, a Wednesday, is in the second week of
  // either grid.
  const sundays = await seedPlanningWeeks(company, 2, "2296-06-07");
  const mondays = await seedPlanningWeeks(company, 2, "2296-06-08");
  await setStartDay(otherCompany, "Monday");
  const sundayOrder = await seedPlannedOrder(company, {
    key: "grid",
    week: sundays[0]!
  });
  const mondayOrder = await seedPlannedOrder(otherCompany, {
    key: "grid",
    week: mondays[0]!
  });

  for (const [f, id] of [
    [company, sundayOrder],
    [otherCompany, mondayOrder]
  ] as const) {
    await updatePlannedOrders(f.db, {
      companyId: f.companyId,
      userId: USER,
      edits: [{ id, dueDate: "2296-06-17" }]
    });
  }

  expect(await periodOf(company, sundayOrder)).toBe(sundays[1]!.id);
  expect(await periodOf(otherCompany, mondayOrder)).toBe(mondays[1]!.id);
});

test("a planned order cannot move to a date only another company's weeks hold", async ({
  company,
  otherCompany
}) => {
  // The Sunday week ends on Saturday 2296-07-11; the Monday week beside it
  // runs to Sunday 2296-07-12.
  const [sunday] = await seedPlanningWeeks(company, 1, "2296-07-05");
  const [monday] = await seedPlanningWeeks(company, 1, "2296-07-06");
  await setStartDay(otherCompany, "Monday");
  const sundayOrder = await seedPlannedOrder(company, {
    key: "horizon",
    week: sunday!
  });
  const mondayOrder = await seedPlannedOrder(otherCompany, {
    key: "horizon",
    week: monday!
  });

  const moveTo = (f: Company, id: string) =>
    updatePlannedOrders(f.db, {
      companyId: f.companyId,
      userId: USER,
      edits: [{ id, dueDate: "2296-07-12" }]
    });
  await expect(moveTo(company, sundayOrder)).rejects.toBeInstanceOf(
    PlannedOrderOutsideHorizonError
  );
  expect(await periodOf(company, sundayOrder)).toBe(sunday!.id);
  expect(await moveTo(otherCompany, mondayOrder)).toEqual([mondayOrder]);
});

// A document of a week that has passed takes the planned orders due before the
// current week. Today is a Sunday, which another company's Monday week also
// holds: that week starts five days earlier and would leave the order not yet
// due.
test("a convert of a passed week's document takes what is overdue in the company's own current week", async ({
  company,
  otherCompany
}) => {
  const [lastWeek] = await seedPlanningWeeks(company, 2, "2296-10-04");
  await seedPlanningWeeks(company, 1, "2296-10-05");
  await setStartDay(otherCompany, "Monday");
  const overdue = await seedPlannedOrder(company, {
    key: "overdue",
    week: lastWeek!,
    dueDate: "2296-10-08"
  });
  const jobId = await seedJob(company, { key: "last-week", quantity: 10 });

  expect(
    await convertPlannedOrdersForActions(company.db, {
      companyId: company.companyId,
      userId: USER,
      asOf: "2296-10-11",
      documents: [
        {
          documentId: jobId,
          quantity: 10,
          plannedOrderId: null,
          itemId: company.partId,
          locationId: company.locationId,
          planningSegmentId: "",
          periodId: lastWeek!.id,
          orderType: "Make"
        }
      ]
    })
  ).toEqual([{ id: overdue, jobId, purchaseOrderLineId: null }]);
});

test("MRP keys a Monday company's worklist to its own weeks beside another company's Sunday weeks", async ({
  client,
  company,
  otherCompany
}) => {
  const run = (f: Company) =>
    runMrp(client, f.db, {
      type: "company",
      id: f.companyId,
      companyId: f.companyId,
      userId: USER
    });
  // The other company's run makes this horizon's Sunday weeks.
  await run(otherCompany);
  await setStartDay(company, "Monday");
  await run(company);
  // Week 31: inside the worklist's 48 weeks, past the 24 a read of both
  // grids would cover.
  const weeks = await getOrCreatePeriods(
    company.db,
    company.companyId,
    parseDate(company.today),
    31
  );
  const farWeek = weeks[30]!;
  await forecast(company, [farWeek.id], () => 20);

  await run(company);

  const weekdays = (rows: { startDate: string | null }[]) =>
    new Set(
      rows.map((row) => getDayOfWeek(parseDate(String(row.startDate)), "en-GB"))
    );
  const actionWeeks = await company.db
    .selectFrom("planningAction as row")
    .innerJoin("period as p", "p.id", "row.periodId")
    .select("p.startDate")
    .where("row.companyId", "=", company.companyId)
    .execute();
  const orderWeeks = await company.db
    .selectFrom("plannedOrder as row")
    .innerJoin("period as p", "p.id", "row.periodId")
    .select("p.startDate")
    .where("row.companyId", "=", company.companyId)
    .execute();
  expect(weekdays(actionWeeks)).toEqual(new Set([0]));
  expect(weekdays(orderWeeks)).toEqual(new Set([0]));
  const farActions = await company.db
    .selectFrom("planningAction")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("periodId", "=", farWeek.id)
    .execute();
  expect(farActions.length).toBeGreaterThan(0);
});
