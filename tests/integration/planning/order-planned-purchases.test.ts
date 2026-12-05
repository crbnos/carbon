// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Order, on the purchasing plan: the planner's suggested orders become planned
// purchase orders, and what each of them answers leaves the plan.

import { expectRefusal } from "@carbon/testing/result";
import { type Company, seed, unwrap, USER } from "@tests/helpers/company";
import {
  type PlanningWeek,
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { expect, test } from "@tests/helpers/test";
import { orderPlannedPurchases } from "~/modules/purchasing/purchasing.server";

/** Two weeks from a Sunday, as the planning grid has them. */
async function planningWeeks(company: Company) {
  const [first, second] = await seedPlanningWeeks(company, 2, "2093-01-04");
  return { first: first!, second: second! };
}

/** The part is bought from the supplier at 3 each, by `conversionFactor`. */
async function boughtPart(
  company: Company,
  { minimumOrderQuantity = 1, conversionFactor = 1 } = {}
) {
  const own = { companyId: company.companyId, createdBy: USER };
  await seed(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "purchaseOrder",
        name: "Purchase Order",
        prefix: "PO-",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("unitOfMeasure")
      .values({ ...own, code: "BOX", name: "Box" })
      .execute();
    await trx
      .insertInto("supplierPart")
      .values({
        ...own,
        itemId: company.partId,
        supplierId: company.supplierId,
        supplierUnitOfMeasureCode: "BOX",
        supplierUnitPrice: 3,
        minimumOrderQuantity,
        conversionFactor
      })
      .execute();
  });
}

/** An order of ten for the week, as the planner places it. */
const orderFor = (company: Company, week: PlanningWeek) => ({
  startDate: week.startDate,
  dueDate: week.startDate,
  periodId: week.id,
  quantity: 10,
  supplierId: company.supplierId,
  unitOfMeasureCode: "EA",
  description: "Bracket"
});

/** A week's suggestion to order ten, the planned order behind it, and the
 *  order the planner places for both. */
async function suggested(company: Company, key: string, week: PlanningWeek) {
  const planningActionId = await seedPlanningAction(company, {
    key,
    type: "Order",
    periodId: week.id
  });
  const plannedOrderId = await seedPlannedOrder(company, {
    key,
    week,
    orderType: "Buy"
  });
  return {
    planningActionId,
    plannedOrderId,
    order: { ...orderFor(company, week), planningActionId, plannedOrderId }
  };
}

type Suggested = Awaited<ReturnType<typeof suggested>>;
type Orders = Parameters<
  typeof orderPlannedPurchases
>[1]["items"][number]["orders"];

const place = (company: Company, orders: Orders) => ({
  locationId: company.locationId,
  items: [{ id: company.partId, orders }]
});

/** The company's purchase orders, the first needed first, with their lines. */
async function purchaseOrders(company: Company) {
  const orders = await company.db
    .selectFrom("purchaseOrder")
    .select(["id", "status", "supplierId", "createdFromPlanning"])
    .where("companyId", "=", company.companyId)
    .execute();
  const lines = await company.db
    .selectFrom("purchaseOrderLine")
    .select([
      "id",
      "purchaseOrderId",
      "itemId",
      "locationId",
      "purchaseQuantity",
      "purchaseUnitOfMeasureCode",
      "conversionFactor",
      "supplierUnitPrice",
      "requiredDate",
      "promisedDate"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("requiredDate")
    .execute();
  return orders
    .map(({ id, ...order }) => ({
      ...order,
      lines: lines.filter((line) => line.purchaseOrderId === id)
    }))
    .sort((a, b) =>
      String(a.lines[0]?.requiredDate).localeCompare(
        String(b.lines[0]?.requiredDate)
      )
    );
}

const quantitiesByDate = (orders: Awaited<ReturnType<typeof purchaseOrders>>) =>
  orders.map((order) =>
    order.lines.map((line) => [line.requiredDate, line.purchaseQuantity])
  );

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
    .select(["status", "purchaseOrderLineId"])
    .where("id", "=", plannedOrderId)
    .executeTakeFirstOrThrow();
  return { action, plannedOrder };
}

const STILL_PLANNED = {
  action: { status: "Open", suggestedQuantity: 10 },
  plannedOrder: { status: "Planned", purchaseOrderLineId: null }
};

/** The supply the plan now counts on, by week. */
const supply = (company: Company) =>
  company.db
    .selectFrom("supplyForecast")
    .select(["periodId", "itemId", "sourceType", "forecastQuantity"])
    .where("companyId", "=", company.companyId)
    .execute();

test("a suggested order becomes a line of a planned purchase order, and leaves the plan", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first } = await planningWeeks(company);
  const suggestion = await suggested(company, "first", first);

  const placed = unwrap(
    await orderPlannedPurchases(as.system(), place(company, [suggestion.order]))
  );

  expect(placed).toMatchObject({
    processedItems: 1,
    refusedOrders: [],
    warnings: []
  });
  const orders = await purchaseOrders(company);
  expect(orders).toEqual([
    {
      status: "Planned",
      supplierId: company.supplierId,
      createdFromPlanning: true,
      lines: [
        {
          id: expect.any(String),
          purchaseOrderId: placed.purchaseOrders[0]!.id,
          itemId: company.partId,
          locationId: company.locationId,
          purchaseQuantity: 10,
          purchaseUnitOfMeasureCode: "BOX",
          conversionFactor: 1,
          supplierUnitPrice: 3,
          requiredDate: "2093-01-04",
          // The supplier has promised nothing yet.
          promisedDate: null
        }
      ]
    }
  ]);
  expect(await planOf(company, suggestion)).toEqual({
    action: { status: "Actioned", suggestedQuantity: 10 },
    plannedOrder: {
      status: "Converted",
      purchaseOrderLineId: orders[0]!.lines[0]!.id
    }
  });
  expect(await supply(company)).toEqual([
    {
      periodId: first.id,
      itemId: company.partId,
      sourceType: "Purchase Order",
      forecastQuantity: 10
    }
  ]);
});

test("an order that should have started already is refused and stays on the plan, while the others are placed", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first, second } = await planningWeeks(company);
  const late = await suggested(company, "late", first);
  const onTime = await suggested(company, "on-time", second);

  const placed = unwrap(
    await orderPlannedPurchases(
      as.system(),
      place(company, [{ ...late.order, startDate: "2026-01-05" }, onTime.order])
    )
  );

  expect(placed.refusedOrders).toEqual([
    { itemId: company.partId, planningSegmentId: "", index: 0 }
  ]);
  expect(quantitiesByDate(await purchaseOrders(company))).toEqual([
    [["2093-01-11", 10]]
  ]);
  expect(await planOf(company, late)).toEqual(STILL_PLANNED);
  expect((await planOf(company, onTime)).action.status).toBe("Actioned");
});

test("when every order should have started already, nothing is placed", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first } = await planningWeeks(company);
  const late = await suggested(company, "late", first);

  const result = await orderPlannedPurchases(
    as.system(),
    place(company, [{ ...late.order, startDate: "2026-01-05" }])
  );

  expect(expectRefusal(result).category).toBe("rule");
  expect(await purchaseOrders(company)).toEqual([]);
  expect(await planOf(company, late)).toEqual(STILL_PLANNED);
  expect(await supply(company)).toEqual([]);
});

test("a supplier gets one purchase order a week, with a line for each date", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first, second } = await planningWeeks(company);
  const order = orderFor(company, first);

  await orderPlannedPurchases(
    as.system(),
    place(company, [
      { ...order, dueDate: "2093-01-05" },
      { ...order, dueDate: "2093-01-05", quantity: 4 },
      { ...order, dueDate: "2093-01-09" },
      orderFor(company, second)
    ])
  );

  expect(quantitiesByDate(await purchaseOrders(company))).toEqual([
    [
      ["2093-01-05", 14],
      ["2093-01-09", 10]
    ],
    [["2093-01-11", 10]]
  ]);
});

test("a later order joins the week's purchase order while that is still planned", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first } = await planningWeeks(company);
  const order = orderFor(company, first);

  await orderPlannedPurchases(as.system(), place(company, [order]));
  await orderPlannedPurchases(
    as.system(),
    place(company, [{ ...order, dueDate: "2093-01-09" }])
  );

  expect(quantitiesByDate(await purchaseOrders(company))).toEqual([
    [
      ["2093-01-04", 10],
      ["2093-01-09", 10]
    ]
  ]);
});

test("an order below the supplier's minimum is raised to it, and the plan counts what it holds", async ({
  as,
  company
}) => {
  // In boxes of twelve, at least two boxes.
  await boughtPart(company, { minimumOrderQuantity: 2, conversionFactor: 12 });
  const { first } = await planningWeeks(company);
  const suggestion = await suggested(company, "first", first);

  await orderPlannedPurchases(
    as.system(),
    place(company, [{ ...suggestion.order, quantity: 1 }])
  );

  expect((await purchaseOrders(company))[0]!.lines).toMatchObject([
    {
      purchaseQuantity: 2,
      purchaseUnitOfMeasureCode: "BOX",
      conversionFactor: 12
    }
  ]);
  expect((await supply(company))[0]!.forecastQuantity).toBe(24);
  expect((await planOf(company, suggestion)).action.status).toBe("Actioned");
});

test("a part whose purchasing is blocked is not ordered", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { first } = await planningWeeks(company);
  const suggestion = await suggested(company, "first", first);
  await seed(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ purchasingBlocked: true })
      .where("itemId", "=", company.partId)
      .execute()
  );

  const result = await orderPlannedPurchases(
    as.system(),
    place(company, [suggestion.order])
  );

  expect(expectRefusal(result).category).toBe("rule");
  expect(await purchaseOrders(company)).toEqual([]);
  expect(await planOf(company, suggestion)).toEqual(STILL_PLANNED);
});

test("another company's part and location are refused", async ({
  as,
  company,
  otherCompany
}) => {
  await boughtPart(company);
  const { first } = await planningWeeks(company);
  const { order } = await suggested(company, "first", first);

  const theirPart = await orderPlannedPurchases(as.system(), {
    locationId: company.locationId,
    items: [{ id: otherCompany.partId, orders: [order] }]
  });
  const theirLocation = await orderPlannedPurchases(as.system(), {
    locationId: otherCompany.locationId,
    items: [{ id: company.partId, orders: [order] }]
  });

  expect(expectRefusal(theirPart).category).toBe("notFound");
  expect(expectRefusal(theirLocation).category).toBe("notFound");
  expect(await purchaseOrders(company)).toEqual([]);
  expect(await purchaseOrders(otherCompany)).toEqual([]);
});
