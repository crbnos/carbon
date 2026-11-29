// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Runs against the local database and PostgREST; skipped without them.

import { describe, expect } from "vitest";
import { clearDemandProjections } from "~/modules/production/production.service";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { seedPlanningWeeks } from "./fixtures/planning";
import { clientRefusing, twoCompanyTest } from "./two-companies";

/** A forecast of 10 a week for the fixture's part. */
const forecast = (f: Fixture, locationId: string, periodIds: string[]) =>
  seed(f, (trx) =>
    trx
      .insertInto("demandProjection")
      .values(
        periodIds.map((periodId) => ({
          itemId: f.partId,
          locationId,
          periodId,
          forecastQuantity: 10,
          companyId: f.companyId,
          createdBy: USER,
          updatedBy: USER
        }))
      )
      .execute()
  );

const forecastWeeks = async (f: Fixture, locationId = f.locationId) =>
  (
    await f.db
      .selectFrom("demandProjection")
      .select("periodId")
      .where("companyId", "=", f.companyId)
      .where("locationId", "=", locationId)
      .orderBy("periodId")
      .execute()
  ).map((row) => row.periodId);

describe("clearing demand forecasts", () => {
  twoCompanyTest("removes the form's weeks of the item at the location, and answers each at 0", async ({ ours, theirs, as }) => {
    const { weeks, cleanup } = await seedPlanningWeeks(ours, 3, "2298-03-03");
    try {
      const all = weeks.map((week) => week.id);
      await forecast(ours, ours.locationId, all);
      await forecast(ours, ours.otherLocationId, all);
      await forecast(theirs, theirs.locationId, all);
      const formWeeks = weeks.slice(0, 2);
      const input = { itemId: ours.partId, locationId: ours.locationId };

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
      expect(await forecastWeeks(ours)).toEqual([weeks[2]!.id]);
      expect(await forecastWeeks(ours, ours.otherLocationId)).toEqual(all);

      await clearDemandProjections(
        as.employee({}),
        { itemId: theirs.partId, locationId: theirs.locationId },
        weeks
      );
      expect(await forecastWeeks(theirs)).toEqual(all);
    } finally {
      await cleanup();
    }
  });

  // A delete per week, sent at once, left some weeks behind when one failed.
  twoCompanyTest("removes no week when one cannot be removed", async ({ ours, as }) => {
    const { weeks, cleanup } = await seedPlanningWeeks(ours, 2, "2298-05-05");
    try {
      const all = weeks.map((week) => week.id);
      await forecast(ours, ours.locationId, all);
      const caller = clientRefusing(
        ({ method, query }) => method === "DELETE" && query.includes(all[1]!)
      );

      const result = await clearDemandProjections(
        as.employee({}, { caller }),
        { itemId: ours.partId, locationId: ours.locationId },
        weeks
      );

      expect(result).toMatchObject({ category: "internal" });
      expect(await forecastWeeks(ours)).toEqual(all);
    } finally {
      await cleanup();
    }
  });
});
