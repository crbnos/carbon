// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Runs against the local database and PostgREST; skipped without them.

import { describe } from "vitest";
import { clearDemandProjections } from "~/modules/production/production.service";
import { clientRefusing } from "./fixtures/callers";
import { type Company, seed, USER } from "./fixtures/company";
import { seedPlanningWeeks } from "./fixtures/planning";
import { expect, test } from "./test";

/** A forecast of 10 a week for the fixture's part. */
const forecast = (company: Company, locationId: string, periodIds: string[]) =>
  seed(company, (trx) =>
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
