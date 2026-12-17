// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company's planning weeks start on its own day, while `period` holds every
// company's weeks side by side. 2296 is this file's year; the MRP case plans
// from today.

import { getDayOfWeek, parseDate } from "@internationalized/date";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import { PlanningWeekChangedError } from "@packages/planning/src/mrp/planned-order-write";
import { writePlanningActions } from "@packages/planning/src/mrp/planning-action-write";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import {
  seedJob,
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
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

/** The weekdays (0 is Monday) the weeks of the rows start on. */
const weekdays = (rows: { startDate: string | null }[]) =>
  new Set(
    rows.map((row) => getDayOfWeek(parseDate(String(row.startDate)), "en-GB"))
  );

const actionWeeks = (company: Company) =>
  company.db
    .selectFrom("planningAction as row")
    .innerJoin("period as p", "p.id", "row.periodId")
    .select("p.startDate")
    .where("row.companyId", "=", company.companyId)
    .execute();

const orderWeeks = (company: Company) =>
  company.db
    .selectFrom("plannedOrder as row")
    .innerJoin("period as p", "p.id", "row.periodId")
    .select("p.startDate")
    .where("row.companyId", "=", company.companyId)
    .execute();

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

/** Each of the company's planning actions of this file's year: its week's
 *  first day, status and whether its assignee is a person's choice. */
const actionsByKey = async (company: Company) =>
  Object.fromEntries(
    (
      await company.db
        .selectFrom("planningAction as row")
        .innerJoin("period as p", "p.id", "row.periodId")
        .select([
          "row.id",
          "p.startDate",
          "row.status",
          "row.assigneeOverridden"
        ])
        .where("row.companyId", "=", company.companyId)
        .execute()
    ).map((row) => [
      row.id.slice(company.prefix.length + "-action-".length),
      [String(row.startDate), row.status, row.assigneeOverridden]
    ])
  );

// MRP keys an action with no order by its week, and reads one on a week it
// does not plan as one of the present week. Left on the old weeks, a
// dismissed action of a later week would pass its dismissal to the present
// week's.
test("a change of the planning week start moves each open and dismissed action with its week", async ({
  company,
  otherCompany
}) => {
  const [first, second] = await seedPlanningWeeks(company, 2, "2296-11-01");
  const [monday] = await seedPlanningWeeks(company, 1, "2296-11-02");
  await seedPlanningAction(company, {
    key: "open",
    type: "Order",
    periodId: first!.id
  });
  await seedPlanningAction(company, {
    key: "dismissed",
    type: "Order",
    periodId: second!.id,
    status: "Dismissed",
    assignee: USER,
    assigneeOverridden: true
  });
  await seedPlanningAction(company, {
    key: "actioned",
    type: "Order",
    periodId: first!.id,
    status: "Actioned"
  });
  // An action on an order has no week in its key.
  const plannedOrderId = await seedPlannedOrder(company, {
    key: "firm",
    week: first!,
    status: "Firm"
  });
  await seedPlanningAction(company, {
    key: "on-order",
    type: "Cancel",
    periodId: first!.id,
    plannedOrderId
  });
  // A Make already on the target week is kept over the one that would move.
  await seedPlanningAction(company, {
    key: "make-old-week",
    type: "Make",
    periodId: first!.id
  });
  await seedPlanningAction(company, {
    key: "make-new-week",
    type: "Make",
    periodId: monday!.id,
    status: "Dismissed"
  });
  await seedPlanningAction(otherCompany, {
    key: "open",
    type: "Order",
    periodId: first!.id
  });

  expect(await setStartDay(company, "Monday")).toBe(true);

  expect(await actionsByKey(company)).toEqual({
    open: ["2296-11-02", "Open", false],
    dismissed: ["2296-11-09", "Dismissed", true],
    actioned: ["2296-11-01", "Actioned", false],
    "on-order": ["2296-11-02", "Open", false],
    "make-new-week": ["2296-11-02", "Dismissed", false]
  });
  expect(await actionsByKey(otherCompany)).toEqual({
    open: ["2296-11-01", "Open", false]
  });

  expect(await setStartDay(company, "Sunday")).toBe(true);
  expect(await actionsByKey(company)).toMatchObject({
    open: ["2296-11-01", "Open", false],
    dismissed: ["2296-11-08", "Dismissed", true]
  });
});

// `period` has no unique key on a week, so one week can have two rows. Two
// forecasts or two actions on them move onto one week: one of each moves.
test("a change of the planning week start keeps one forecast and one action of a week that has two rows", async ({
  company
}) => {
  const [week] = await seedPlanningWeeks(company, 1, "2296-12-06");
  const twin = { ...week!, id: `${week!.id}-twin` };
  await company.db
    .insertInto("period")
    .values({ ...twin, periodType: "Week" })
    .onConflict((oc) => oc.doNothing())
    .execute();
  await forecast(company, [week!.id], () => 10);
  await forecast(company, [twin.id], () => 99);
  // The forecast written last is the one kept.
  await company.db
    .updateTable("demandProjection")
    .set({ updatedAt: sql`now() + interval '1 hour'` })
    .where("companyId", "=", company.companyId)
    .where("periodId", "=", twin.id)
    .execute();
  await seedPlanningAction(company, {
    key: "week",
    type: "Order",
    periodId: week!.id
  });
  await seedPlanningAction(company, {
    key: "twin",
    type: "Order",
    periodId: twin.id
  });

  expect(await setStartDay(company, "Monday")).toBe(true);

  expect(await forecastWeeks(company)).toEqual([["2296-12-07", 99]]);
  expect(Object.values(await actionsByKey(company))).toEqual([
    ["2296-12-07", "Open", false]
  ]);
});

// MRP reads and zeroes only the actuals of its own weeks, and Inventory sums
// every actual: one left on an old week is counted beside its new one.
test("a change of the planning week start drops the company's actuals on the old weeks", async ({
  company,
  otherCompany
}) => {
  const weeks = await seedPlanningWeeks(company, 2, "2296-08-02");
  const actuals = (f: Company) =>
    seedBatch(f, async (trx) => {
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

// MRP never rewrites a Firm order, so the change sets its week: the new week
// that holds its due date, which is not always the week a day later.
test("a change of the planning week start moves each Firm planned order to the week that holds its due date", async ({
  company,
  otherCompany
}) => {
  // 2296-08-02 is a Sunday.
  const [, week] = await seedPlanningWeeks(company, 2, "2296-08-02");
  const onSunday = await seedPlannedOrder(company, {
    key: "firm-sunday",
    week: week!,
    status: "Firm",
    dueDate: "2296-08-09"
  });
  const midweek = await seedPlannedOrder(company, {
    key: "firm-midweek",
    week: week!,
    status: "Firm",
    dueDate: "2296-08-13"
  });
  const planned = await seedPlannedOrder(company, {
    key: "planned",
    week: week!
  });
  const others = await seedPlannedOrder(otherCompany, {
    key: "firm-other",
    week: week!,
    status: "Firm",
    dueDate: "2296-08-09"
  });
  const weekOf = async (f: Company, plannedOrderId: string) =>
    String(
      (
        await f.db
          .selectFrom("plannedOrder as row")
          .innerJoin("period as p", "p.id", "row.periodId")
          .select("p.startDate")
          .where("row.id", "=", plannedOrderId)
          .where("row.companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).startDate
    );

  await setStartDay(company, "Monday");

  // Sunday the 9th is the last day of the Monday week before.
  expect(await weekOf(company, onSunday)).toBe("2296-08-03");
  expect(await weekOf(company, midweek)).toBe("2296-08-10");
  // MRP rewrites a Planned order on its run; another company's stay.
  expect(await weekOf(company, planned)).toBe("2296-08-09");
  expect(await weekOf(otherCompany, others)).toBe("2296-08-09");

  await setStartDay(company, "Sunday");

  expect(await weekOf(company, onSunday)).toBe("2296-08-09");
  expect(await weekOf(company, midweek)).toBe("2296-08-09");
});

// The settings row lock orders two changes: the second reads the first's day.
test("two changes of the planning week start at once move each forecast once", async ({
  company,
  connect
}) => {
  // 2296-09-06 is a Sunday.
  const weeks = await seedPlanningWeeks(company, 1, "2296-09-06");
  await forecast(
    company,
    weeks.map((week) => week.id)
  );
  const person = await connect();
  const secondPid = await backendPid(company.db);
  const personPid = await backendPid(person);
  let done = false;
  let second: Promise<boolean | null> = Promise.resolve(null);

  await person.transaction().execute(async (trx) => {
    await setPlanningWeekStartDay(trx, {
      companyId: company.companyId,
      userId: USER,
      startDay: "Monday"
    });
    second = setStartDay(company, "Monday").finally(() => {
      done = true;
    });
    await waitUntilBlocked(await connect(), personPid, secondPid, () => done);
    expect(done).toBe(false);
  });

  // It is already Monday when the second change reads the day.
  expect(await second).toBe(false);
  expect(
    (await forecastWeeks(company)).filter(([week]) => week! >= "2296-09-01")
  ).toEqual([["2296-09-07", 10]]);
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
      userId: USER,
      trigger: "Manual"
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

  expect(weekdays(await actionWeeks(company))).toEqual(new Set([0]));
  expect(weekdays(await orderWeeks(company))).toEqual(new Set([0]));
  const farActions = await company.db
    .selectFrom("planningAction")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("periodId", "=", farWeek.id)
    .execute();
  expect(farActions.length).toBeGreaterThan(0);
});

// The run reads the day first and writes much later. A change that commits in
// between deleted the old weeks' actuals and moved the forecasts: the old
// plan would write actuals back on weeks no later run zeroes. The run's write
// waits on the lock the test holds, so the change commits after the run read
// and planned.
test("an MRP run that read the old start day plans again in the new weeks", async ({
  client,
  company,
  connect
}) => {
  const weeks = await getOrCreatePeriods(
    company.db,
    company.companyId,
    parseDate(company.today),
    3
  );
  await forecast(company, [weeks[2]!.id], () => 20);
  // An open job is actual supply: the run writes it on the job's week.
  await seedJob(company, { key: "race", quantity: 10 });
  const person = await connect();
  const runPid = await backendPid(company.db);
  const personPid = await backendPid(person);
  let done = false;
  let running: Promise<unknown> = Promise.resolve();

  await person.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mrp:${company.companyId}`}, 0))`.execute(
      trx
    );
    running = runMrp(client, company.db, {
      type: "company",
      id: company.companyId,
      companyId: company.companyId,
      userId: USER,
      trigger: "Manual"
    }).finally(() => {
      done = true;
    });
    await waitUntilBlocked(await connect(), personPid, runPid, () => done);
    expect(done).toBe(false);
    await setPlanningWeekStartDay(trx, {
      companyId: company.companyId,
      userId: USER,
      startDay: "Monday"
    });
  });
  await running;

  const actualWeeks = await company.db
    .selectFrom("supplyActual as row")
    .innerJoin("period as p", "p.id", "row.periodId")
    .select("p.startDate")
    .where("row.companyId", "=", company.companyId)
    .execute();
  expect(weekdays(actualWeeks)).toEqual(new Set([0]));
  expect(weekdays(await orderWeeks(company))).toEqual(new Set([0]));
  expect(weekdays(await actionWeeks(company))).toEqual(new Set([0]));
});

// The worklist is written after the plan, in a transaction of its own: a
// change can commit between the two.
test("the worklist of a run that planned in the old start day is not written", async ({
  company
}) => {
  const [week] = await seedPlanningWeeks(company, 1, "2296-04-05");
  await seedPlanningAction(company, {
    key: "open",
    type: "Order",
    periodId: week!.id
  });
  await setStartDay(company, "Monday");
  const write = (weekStartDay: "Sunday" | "Monday") =>
    writePlanningActions(company.db, {
      companyId: company.companyId,
      userId: USER,
      candidates: [],
      periods: [],
      toleranceDays: 7,
      weekStartDay
    });

  await expect(write("Sunday")).rejects.toBeInstanceOf(
    PlanningWeekChangedError
  );
  expect(Object.keys(await actionsByKey(company))).toEqual(["open"]);

  // In the company's day it writes: no candidate needs the action now.
  expect((await write("Monday"))?.deleteIds).toHaveLength(1);
  expect(await actionsByKey(company)).toEqual({});
});
