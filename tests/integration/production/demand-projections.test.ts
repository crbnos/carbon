// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
import { clientRefusing } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { seedPlanningWeeks } from "@tests/helpers/planning";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  clearDemandProjections,
  writeDemandProjections
} from "~/modules/production/production.service";
import { setPlanningWeekStartDay } from "~/modules/settings/settings.service";

/** A forecast of 10 a week for the fixture's part. */
const forecast = (company: Company, locationId: string, periodIds: string[]) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("demandProjection")
      .values(
        periodIds.map((periodId) => ({
          itemId: company.partId,
          locationId,
          periodId,
          forecastQuantity: 10,
          companyId: company.companyId,
          createdBy: USER,
          updatedBy: USER
        }))
      )
      .execute()
  );

const forecastWeeks = async (
  company: Company,
  locationId = company.locationId
) =>
  (
    await company.db
      .selectFrom("demandProjection")
      .select("periodId")
      .where("companyId", "=", company.companyId)
      .where("locationId", "=", locationId)
      .orderBy("periodId")
      .execute()
  ).map((row) => row.periodId);

describe("clearing demand forecasts", () => {
  test("removes the form's weeks of the item at the location, and answers each at 0", async ({
    as,
    company,
    otherCompany
  }) => {
    const weeks = await seedPlanningWeeks(company, 3, "2298-03-03");
    const all = weeks.map((week) => week.id);
    await forecast(company, company.locationId, all);
    await forecast(company, company.otherLocationId, all);
    await forecast(otherCompany, otherCompany.locationId, all);
    const formWeeks = weeks.slice(0, 2);
    const input = { itemId: company.partId, locationId: company.locationId };

    const result = await clearDemandProjections(
      as.employee({}),
      input,
      formWeeks
    );

    expect(result).toEqual({
      ...input,
      weeks: formWeeks.map((week) => ({
        weekStart: week.startDate,
        periodId: week.id,
        quantity: 0
      }))
    });
    expect(await forecastWeeks(company)).toEqual([weeks[2]!.id]);
    expect(await forecastWeeks(company, company.otherLocationId)).toEqual(all);

    await clearDemandProjections(
      as.employee({}),
      { itemId: otherCompany.partId, locationId: otherCompany.locationId },
      weeks
    );
    expect(await forecastWeeks(otherCompany)).toEqual(all);
  });

  // A delete per week, sent at once, left some weeks behind when one failed.
  test("removes no week when one cannot be removed", async ({
    as,
    company
  }) => {
    const weeks = await seedPlanningWeeks(company, 2, "2298-05-05");
    const all = weeks.map((week) => week.id);
    await forecast(company, company.locationId, all);
    const caller = clientRefusing(
      ({ method, query }) => method === "DELETE" && query.includes(all[1]!)
    );

    const result = await clearDemandProjections(
      as.employee({}, { caller }),
      { itemId: company.partId, locationId: company.locationId },
      weeks
    );

    expect(result).toMatchObject({ category: "internal" });
    expect(await forecastWeeks(company)).toEqual(all);
  });
});

// A save reads the form's weeks, then writes: a change of the planning week
// start day can commit between the two.
describe("a forecast saved beside a change of the planning week start", () => {
  const rowsOn = (
    company: Company,
    weeks: { id: string; startDate: string }[],
    forecastQuantity: number
  ) =>
    weeks.map((week) => ({
      itemId: company.partId,
      locationId: company.locationId,
      periodId: week.id,
      weekStart: week.startDate,
      forecastQuantity,
      companyId: company.companyId,
      createdBy: USER,
      updatedBy: USER
    }));

  /** The company's forecasts from `firstDay` on, as week start and quantity. */
  const forecastsFrom = async (company: Company, firstDay: string) =>
    (
      await company.db
        .selectFrom("demandProjection as dp")
        .innerJoin("period as p", "p.id", "dp.periodId")
        .select(["p.startDate", "dp.forecastQuantity"])
        .where("dp.companyId", "=", company.companyId)
        .where("p.startDate", ">=", firstDay)
        .orderBy("p.startDate")
        .execute()
    ).map((row) => [String(row.startDate), Number(row.forecastQuantity)]);

  test("a save or a delete on the weeks of the day before the change is refused, and the moved forecast stays", async ({
    as,
    company
  }) => {
    // 2298-07-10 is a Sunday.
    const weeks = await seedPlanningWeeks(company, 2, "2298-07-10");
    const input = { itemId: company.partId, locationId: company.locationId };

    // On the company's own weeks the save is taken.
    expect(
      await writeDemandProjections(
        as.employee({}),
        input,
        rowsOn(company, weeks, 20)
      )
    ).toMatchObject({ weeks: weeks.map((week) => ({ periodId: week.id })) });

    await company.db.transaction().execute((trx) =>
      setPlanningWeekStartDay(trx, {
        companyId: company.companyId,
        userId: USER,
        startDay: "Monday"
      })
    );
    const moved = [
      ["2298-07-11", 20],
      ["2298-07-18", 20]
    ];

    expect(
      await writeDemandProjections(
        as.employee({}),
        input,
        rowsOn(company, weeks, 30)
      )
    ).toMatchObject({ category: "conflict" });
    expect(await forecastsFrom(company, "2298-07-10")).toEqual(moved);

    expect(
      await clearDemandProjections(as.employee({}), input, weeks)
    ).toMatchObject({ category: "conflict" });
    expect(await forecastsFrom(company, "2298-07-10")).toEqual(moved);
  });

  test("a save that writes while the change is in flight waits for it, and is refused", async ({
    as,
    company,
    connect
  }) => {
    // 2298-08-07 is a Sunday.
    const weeks = await seedPlanningWeeks(company, 2, "2298-08-07");
    const input = { itemId: company.partId, locationId: company.locationId };
    const person = await connect();
    const savePid = await backendPid(company.db);
    const personPid = await backendPid(person);
    let done = false;
    let saving: Promise<unknown> = Promise.resolve();

    await person.transaction().execute(async (trx) => {
      await setPlanningWeekStartDay(trx, {
        companyId: company.companyId,
        userId: USER,
        startDay: "Monday"
      });
      // The change has moved its rows: it does not see what the save writes.
      saving = writeDemandProjections(
        as.employee({}),
        input,
        rowsOn(company, weeks, 30)
      ).finally(() => {
        done = true;
      });
      await waitUntilBlocked(await connect(), personPid, savePid, () => done);
      expect(done).toBe(false);
    });

    expect(await saving).toMatchObject({ category: "conflict" });
    expect(await forecastsFrom(company, "2298-08-07")).toEqual([]);
  });
});
