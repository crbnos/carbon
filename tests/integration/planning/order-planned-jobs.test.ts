// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Make, on the production plan: the planner's suggested orders become planned
// jobs, and what each of them answers leaves the plan.

import { expectRefusal } from "@carbon/testing/result";
import { type Company, seed, unwrap } from "@tests/helpers/company";
import { setMethod } from "@tests/helpers/method";
import {
  type PlanningWeek,
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { orderPlannedJobs } from "~/modules/production/production.server";

/** The assembly takes two of the part. */
async function madeAssembly(company: Company) {
  await setMethod(company, company.assemblyId, {
    operation: "Assemble",
    uses: [{ itemId: company.partId, quantity: 2 }]
  });
  await seed(company, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "job",
        name: "Job",
        prefix: "J-",
        companyId: company.companyId
      })
      .execute()
  );
}

async function planningWeeks(company: Company) {
  const [first, second] = await seedPlanningWeeks(company, 2, "2092-01-06");
  return { first: first!, second: second! };
}

/** A week's suggestion to make ten, the planned order behind it, and the order
 *  the planner places for both. */
async function suggested(company: Company, key: string, week: PlanningWeek) {
  const planningActionId = await seedPlanningAction(company, {
    key,
    type: "Make",
    itemId: company.assemblyId,
    periodId: week.id
  });
  const plannedOrderId = await seedPlannedOrder(company, {
    key,
    week,
    itemId: company.assemblyId
  });
  return {
    planningActionId,
    plannedOrderId,
    order: {
      startDate: week.startDate,
      dueDate: week.endDate,
      periodId: week.id,
      quantity: 10,
      planningActionId,
      plannedOrderId
    }
  };
}

type Suggested = Awaited<ReturnType<typeof suggested>>;

type Orders = Parameters<typeof orderPlannedJobs>[1]["items"][number]["orders"];

const place = (company: Company, orders: Orders) => ({
  locationId: company.locationId,
  items: [{ id: company.assemblyId, orders }]
});

const jobs = (company: Company) =>
  company.db
    .selectFrom("job")
    .select([
      "id",
      "jobId",
      "itemId",
      "status",
      "quantity",
      "startDate",
      "dueDate",
      "deadlineType",
      "locationId"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

async function planOf(
  company: Company,
  { planningActionId, plannedOrderId }: Suggested
) {
  const action = await company.db
    .selectFrom("planningAction")
    .select(["status", "suggestedQuantity"])
    .where("id", "=", planningActionId)
    .executeTakeFirstOrThrow();
  const plannedOrder = await company.db
    .selectFrom("plannedOrder")
    .select(["status", "jobId"])
    .where("id", "=", plannedOrderId)
    .executeTakeFirstOrThrow();
  return { action, plannedOrder };
}

const STILL_PLANNED = {
  action: { status: "Open", suggestedQuantity: 10 },
  plannedOrder: { status: "Planned", jobId: null }
};

/** The supply the plan now counts on, by week. */
const supply = (company: Company) =>
  company.db
    .selectFrom("supplyForecast")
    .select(["periodId", "itemId", "sourceType", "forecastQuantity"])
    .where("companyId", "=", company.companyId)
    .execute();

test("a suggested order becomes a planned job with its method, and leaves the plan", async ({
  as,
  company,
  db
}) => {
  await madeAssembly(company);
  const { first } = await planningWeeks(company);
  const suggestion = await suggested(company, "first", first);

  const placed = unwrap(
    await orderPlannedJobs(as.system(), place(company, [suggestion.order]))
  );

  const [job, ...others] = await jobs(company);
  expect(others).toEqual([]);
  expect(job).toEqual({
    id: expect.any(String),
    jobId: expect.stringMatching(/^J-/),
    itemId: company.assemblyId,
    status: "Planned",
    quantity: 10,
    startDate: "2092-01-06",
    dueDate: "2092-01-12",
    deadlineType: "Soft Deadline",
    locationId: company.locationId
  });
  expect(
    await db
      .selectFrom("jobMaterial")
      .select(["itemId", "quantity", "estimatedQuantity"])
      .where("jobId", "=", job!.id)
      .execute()
  ).toEqual([{ itemId: company.partId, quantity: 2, estimatedQuantity: 20 }]);
  expect(await planOf(company, suggestion)).toEqual({
    action: { status: "Actioned", suggestedQuantity: 10 },
    plannedOrder: { status: "Converted", jobId: job!.id }
  });
  expect(await supply(company)).toEqual([
    {
      periodId: first.id,
      itemId: company.assemblyId,
      sourceType: "Production Order",
      forecastQuantity: 10
    }
  ]);
  expect(placed).toEqual({
    jobs: [{ id: job!.id, readableId: job!.jobId }],
    alreadyPlannedItemCount: 0,
    noDemandItemCount: 0,
    processedItems: 1,
    totalItems: 1,
    refusedOrders: [],
    warnings: [],
    errors: []
  });
});

test("an order that should have started already is refused and stays on the plan, while the others are made", async ({
  as,
  company
}) => {
  await madeAssembly(company);
  const { first, second } = await planningWeeks(company);
  const late = await suggested(company, "late", first);
  const onTime = await suggested(company, "on-time", second);

  const placed = unwrap(
    await orderPlannedJobs(
      as.system(),
      place(company, [{ ...late.order, startDate: "2026-01-05" }, onTime.order])
    )
  );

  expect(placed.refusedOrders).toEqual([
    { itemId: company.assemblyId, planningSegmentId: "", index: 0 }
  ]);
  expect((await jobs(company)).map((job) => job.startDate)).toEqual([
    "2092-01-13"
  ]);
  expect(await planOf(company, late)).toEqual(STILL_PLANNED);
  expect((await planOf(company, onTime)).action.status).toBe("Actioned");
});

test("an order with no start is late when its due date leaves too little lead time", async ({
  as,
  company
}) => {
  await madeAssembly(company);
  const { first } = await planningWeeks(company);
  const late = await suggested(company, "late", first);
  await seed(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ leadTime: 36_500 })
      .where("itemId", "=", company.assemblyId)
      .execute()
  );

  // A hundred years of lead time before 2092 began long ago.
  const result = await orderPlannedJobs(
    as.system(),
    place(company, [{ ...late.order, startDate: null }])
  );

  expect(expectRefusal(result).category).toBe("rule");
  expect(await jobs(company)).toEqual([]);
  expect(await planOf(company, late)).toEqual(STILL_PLANNED);
  expect(await supply(company)).toEqual([]);
});

test.for(["manufacturingBlocked", "requiresConfiguration"] as const)(
  "a part with %s is not made from the plan",
  async (reason, { as, company }) => {
    await madeAssembly(company);
    const { first } = await planningWeeks(company);
    const suggestion = await suggested(company, "first", first);
    await seed(company, (trx) =>
      trx
        .updateTable("itemReplenishment")
        .set({ [reason]: true })
        .where("itemId", "=", company.assemblyId)
        .execute()
    );

    const result = await orderPlannedJobs(
      as.system(),
      place(company, [suggestion.order])
    );

    expect(expectRefusal(result).category).toBe("rule");
    expect(await jobs(company)).toEqual([]);
    expect(await planOf(company, suggestion)).toEqual(STILL_PLANNED);
  }
);

test("another company's part and location are refused", async ({
  as,
  company,
  otherCompany
}) => {
  await madeAssembly(company);
  const { first } = await planningWeeks(company);
  const { order } = await suggested(company, "first", first);

  const theirPart = await orderPlannedJobs(as.system(), {
    locationId: company.locationId,
    items: [{ id: otherCompany.assemblyId, orders: [order] }]
  });
  const theirLocation = await orderPlannedJobs(as.system(), {
    locationId: otherCompany.locationId,
    items: [{ id: company.assemblyId, orders: [order] }]
  });

  expect(expectRefusal(theirPart).category).toBe("notFound");
  expect(expectRefusal(theirLocation).category).toBe("notFound");
  expect(await jobs(company)).toEqual([]);
  expect(await jobs(otherCompany)).toEqual([]);
});
