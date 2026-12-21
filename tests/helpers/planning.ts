// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The planning database tests' rows: weekly periods, planned orders, planning
// actions and Planned jobs, each in an always-post fixture's company.

import type { KyselyDatabase } from "@carbon/database/client";
import { parseDate } from "@internationalized/date";
import type { Insertable } from "kysely";
import { type Company, seedBatch, USER } from "./company";
import type { Db } from "./database";

export type PlanningWeek = { id: string; startDate: string; endDate: string };

/**
 * `count` consecutive weeks from `firstDay`. `period` has no company: every test
 * shares one row for a week, and a run's teardown removes them. Each test file
 * takes its own year: a test that looks up the week of a date reads every
 * period.
 */
export async function seedPlanningWeeks(
  { db }: { db: Db },
  count: number,
  firstDay: string
): Promise<PlanningWeek[]> {
  const start = parseDate(firstDay);
  const weeks = Array.from({ length: count }, (_, index) => {
    const startDate = start.add({ weeks: index });
    return {
      id: `test-week-${startDate}`,
      startDate: startDate.toString(),
      endDate: startDate.add({ days: 6 }).toString()
    };
  });
  await db
    .insertInto("period")
    .values(weeks.map((week) => ({ ...week, periodType: "Week" as const })))
    .onConflict((oc) => oc.doNothing())
    .execute();
  return weeks;
}

type PlannedOrderRow = Insertable<KyselyDatabase["plannedOrder"]>;

/**
 * A planned order of the fixture's part in `week`, id `{prefix}-planned-{key}`:
 * Make, Planned, 10, released on the week's first day and due 4 days later.
 * A Firm one is stamped as firmed by the test user.
 */
export async function seedPlannedOrder(
  f: Company,
  overrides: { key: string; week: PlanningWeek } & Partial<
    Omit<PlannedOrderRow, "id" | "companyId">
  >
): Promise<string> {
  const { key, week, ...row } = overrides;
  const id = `${f.prefix}-planned-${key}`;
  const status = row.status ?? "Planned";
  const firstDay = parseDate(week.startDate);
  await seedBatch(f, (trx) =>
    trx
      .insertInto("plannedOrder")
      .values({
        itemId: f.partId,
        locationId: f.locationId,
        planningSegmentId: "",
        orderType: "Make",
        quantity: 10,
        dueDate: firstDay.add({ days: 4 }).toString(),
        releaseDate: firstDay.toString(),
        periodId: week.id,
        splitIndex: 0,
        firmedBy: status === "Firm" ? USER : null,
        firmedAt: status === "Firm" ? f.today : null,
        createdBy: USER,
        ...row,
        status,
        id,
        companyId: f.companyId
      })
      .execute()
  );
  return id;
}

type PlanningActionRow = Insertable<KyselyDatabase["planningAction"]>;

/**
 * An Open planning action on the fixture's part, id `{prefix}-action-{key}`,
 * suggesting 10 today. A change action names its target (`plannedOrderId`,
 * `jobId` or `purchaseOrderLineId`); an Order or Make names none.
 */
export async function seedPlanningAction(
  f: Company,
  overrides: {
    key: string;
    type: PlanningActionRow["type"];
    periodId: string;
  } & Partial<Omit<PlanningActionRow, "id" | "companyId">>
): Promise<string> {
  const { key, ...row } = overrides;
  const id = `${f.prefix}-action-${key}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("planningAction")
      .values({
        status: "Open",
        itemId: f.partId,
        locationId: f.locationId,
        planningSegmentId: "",
        suggestedQuantity: 10,
        suggestedDate: f.today,
        horizonDate: f.today,
        createdBy: USER,
        ...row,
        id,
        companyId: f.companyId
      })
      .execute()
  );
  return id;
}

/** A Planned job of the fixture's part, id `{prefix}-job-{key}`. */
export async function seedJob(
  f: Company,
  args: { key: string; quantity: number }
): Promise<string> {
  const id = `${f.prefix}-job-${args.key}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("job")
      .values({
        id,
        jobId: `J-${args.key}`,
        itemId: f.partId,
        quantity: args.quantity,
        status: "Planned",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** Sets an item's scrap rate (a fraction: 0.15 = 15 %). */
export async function seedScrapRate(
  f: Company,
  itemId: string,
  scrapPercentage: number
): Promise<void> {
  await seedBatch(f, async (trx) => {
    const rows = await trx
      .updateTable("itemReplenishment")
      .set({ scrapPercentage })
      .where("itemId", "=", itemId)
      .where("companyId", "=", f.companyId)
      .returning("itemId")
      .execute();
    if (rows.length !== 1) {
      throw new Error(`Item ${itemId} has no replenishment row to update`);
    }
  });
}
