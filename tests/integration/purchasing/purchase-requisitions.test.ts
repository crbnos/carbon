// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Purchase requisitions: anyone asks purchasing for a quantity of a part; a buyer
// orders it from the queue onto a Draft PO line for the chosen supplier.

import {
  hasOpenPurchaseRequisition,
  requestPurchaseForMaterialRequest
} from "@mes/services/purchase-requisition.server";
import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  cancelPurchaseRequisition,
  createPurchaseRequisition,
  deletePurchaseOrderLine,
  deletePurchaseOrders,
  dismissPurchaseRequisitions,
  getMyPurchaseRequisitions,
  getPurchaseRequisition,
  getPurchaseRequisitions,
  orderPurchaseRequisitions,
  updatePurchaseRequisition
} from "~/modules/purchasing/purchasing.server";

/** A supervisor: an employee with no purchasing access. */
const SUPERVISOR = {} as const;
const BUYER = { "purchasing.purchaseOrders": "all" } as const;
const VIEWER = { "purchasing.purchaseOrders": ["view"] } as const;

/**
 * The part is bought from the supplier (preferred) in boxes of 10 at 30 a box,
 * 25 a box from 5 boxes, with a minimum of 2 boxes.
 */
async function boughtPart(company: Company) {
  const own = { companyId: company.companyId, createdBy: USER };
  await seedBatch(company, async (trx) => {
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
    const part = await trx
      .insertInto("supplierPart")
      .values({
        ...own,
        itemId: company.partId,
        supplierId: company.supplierId,
        supplierUnitOfMeasureCode: "BOX",
        supplierUnitPrice: 30,
        minimumOrderQuantity: 2,
        conversionFactor: 10
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("supplierPartPrice")
      .values({
        ...own,
        supplierPartId: part.id,
        quantity: 5,
        supplierUnitPrice: 25
      })
      .execute();
    await trx
      .updateTable("itemReplenishment")
      .set({ preferredSupplierId: company.supplierId })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
}

const ask = (company: Company, quantity: number, neededBy = "2093-02-01") => ({
  itemId: company.partId,
  locationId: company.locationId,
  quantity,
  neededBy
});

/** The company's purchase orders with their lines. */
async function purchaseOrderLines(company: Company) {
  return company.db
    .selectFrom("purchaseOrderLine as pol")
    .innerJoin("purchaseOrder as po", "po.id", "pol.purchaseOrderId")
    .select([
      "pol.id",
      "po.id as purchaseOrderId",
      "po.status",
      "pol.itemId",
      "pol.purchaseQuantity",
      "pol.purchaseUnitOfMeasureCode",
      "pol.conversionFactor",
      "pol.supplierUnitPrice",
      "pol.requiredDate",
      "pol.locationId"
    ])
    .where("pol.companyId", "=", company.companyId)
    .orderBy("pol.sortOrder")
    .execute();
}

test("a supervisor's requisition is in the buyer's queue with the part's suppliers", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 25))
  );

  const queue = unwrap(await getPurchaseRequisitions(as.employee(VIEWER), {}));
  expect(queue).toEqual([
    expect.objectContaining({
      id,
      itemId: company.partId,
      quantity: 25,
      neededBy: "2093-02-01",
      supplierId: company.supplierId,
      quantityOnHand: 0,
      quantityOnOrder: 0,
      draftPurchaseOrder: null,
      suppliers: [
        expect.objectContaining({
          supplierId: company.supplierId,
          preferred: true,
          unitPrice: 30,
          conversionFactor: 10,
          minimumOrderQuantity: 2
        })
      ]
    })
  ]);
});

test("the queue and ordering are for buyers only", async ({ as, company }) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 25))
  );

  const queue = await getPurchaseRequisitions(as.employee(SUPERVISOR), {});
  expect(queue).toBeRefused({ category: "forbidden" });
  const order = await orderPurchaseRequisitions(as.employee(VIEWER), {
    ids: [id]
  });
  expect(order).toBeRefused({ category: "forbidden" });
});

test("a resubmitted requisition returns the first one instead of adding another", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const request = { ...ask(company, 25), id: `preq_${company.prefix}` };

  const first = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), request)
  );
  const again = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), request)
  );

  expect(again).toEqual(first);
  const mine = unwrap(
    await getMyPurchaseRequisitions(as.employee(SUPERVISOR), {})
  );
  expect(mine).toHaveLength(1);
});

test("a requisition for another company's part is refused", async ({
  as,
  company,
  otherCompany
}) => {
  const refused = await createPurchaseRequisition(as.employee(SUPERVISOR), {
    ...ask(company, 1),
    itemId: otherCompany.partId
  });
  expect(refused).toBeRefused({ category: "notFound" });
});

test("ordering puts the requisition on a Draft PO line in the supplier's unit, at its price break", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 55))
  );

  const placed = unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] })
  );

  const lines = await purchaseOrderLines(company);
  expect(lines).toEqual([
    {
      id: expect.any(String),
      purchaseOrderId: placed.purchaseOrders[0]!.id,
      status: "Draft",
      itemId: company.partId,
      // 55 each is 5.5 boxes, ordered in whole boxes: 6, past the 5-box break
      purchaseQuantity: 6,
      purchaseUnitOfMeasureCode: "BOX",
      conversionFactor: 10,
      supplierUnitPrice: 25,
      requiredDate: "2093-02-01",
      locationId: company.locationId
    }
  ]);
  expect(placed).toMatchObject({
    ordered: [
      { requisitionId: id, purchaseOrderId: lines[0]!.purchaseOrderId }
    ],
    refused: [],
    alreadyHandled: []
  });
  expect(unwrap(await getPurchaseRequisitions(as.employee(BUYER), {}))).toEqual(
    []
  );
  expect(
    unwrap(await getMyPurchaseRequisitions(as.employee(SUPERVISOR), {}))
  ).toEqual([
    expect.objectContaining({
      id,
      status: "Ordered",
      purchaseOrderId: lines[0]!.purchaseOrderId
    })
  ]);
  const mine = (status: "Open" | "Ordered") =>
    getMyPurchaseRequisitions(as.employee(SUPERVISOR), { status });
  expect(unwrap(await mine("Open"))).toEqual([]);
  expect(unwrap(await mine("Ordered")).map((r) => r.id)).toEqual([id]);
});

test("a small requisition is raised to the supplier's minimum", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 3))
  );

  unwrap(await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] }));

  const [line] = await purchaseOrderLines(company);
  expect(line).toMatchObject({ purchaseQuantity: 2, supplierUnitPrice: 30 });
});

test("ordering again changes nothing, and a later requisition joins the same Draft PO", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const first = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );
  unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [first.id] })
  );

  const retried = unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [first.id] })
  );
  expect(retried).toMatchObject({ ordered: [], alreadyHandled: [first.id] });

  const second = unwrap(
    await createPurchaseRequisition(
      as.employee(SUPERVISOR),
      ask(company, 30, "2093-03-01")
    )
  );
  unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [second.id] })
  );

  const lines = await purchaseOrderLines(company);
  expect(lines.map((line) => line.purchaseQuantity)).toEqual([2, 3]);
  expect(new Set(lines.map((line) => line.purchaseOrderId)).size).toBe(1);
});

test("two buyers ordering the same requisition at once make one line", async ({
  as,
  company,
  connect
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );
  const [one, two] = await Promise.all([connect(), connect()]);

  const results = await Promise.all([
    orderPurchaseRequisitions(as.employee(BUYER, { pg: one }), { ids: [id] }),
    orderPurchaseRequisitions(as.employee(BUYER, { pg: two }), { ids: [id] })
  ]);

  const ordered = results.flatMap((result) => unwrap(result).ordered);
  expect(ordered).toHaveLength(1);
  expect(await purchaseOrderLines(company)).toHaveLength(1);
});

test("deleting the PO line puts the requisition back in the queue", async ({
  as,
  company,
  connect
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );
  unwrap(await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] }));
  const [line] = await purchaseOrderLines(company);

  // A delete that leaves the requisition Ordered is refused.
  await expect(
    company.db
      .deleteFrom("purchaseOrderLine")
      .where("id", "=", line!.id)
      .execute()
  ).rejects.toThrow(/still used by a "purchaseRequisition"/);

  // An edit of a purchase order holds one connection for its lock.
  const pg = await connect({ maxConnections: 2 });
  unwrap(
    await deletePurchaseOrderLine(as.employee(BUYER, { pg }), {
      purchaseOrderLineId: line!.id
    })
  );

  expect(
    unwrap(await getPurchaseRequisitions(as.employee(BUYER), {})).map(
      (r) => r.id
    )
  ).toEqual([id]);
  expect(
    unwrap(await getPurchaseRequisition(as.employee(SUPERVISOR), { id }))
  ).toMatchObject({ status: "Open", purchaseOrderId: null });
});

test("deleting the PO puts its requisitions back in the queue", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );
  const placed = unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] })
  );

  unwrap(
    await deletePurchaseOrders(as.employee(BUYER), {
      purchaseOrderIds: [placed.purchaseOrders[0]!.id]
    })
  );

  expect(await purchaseOrderLines(company)).toEqual([]);
  expect(
    unwrap(await getPurchaseRequisition(as.employee(SUPERVISOR), { id }))
  ).toMatchObject({ status: "Open", purchaseOrderId: null });
});

test("a material request's requisition, once ordered or received, is still its one requisition", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const materialRequestId = `${company.prefix}-mr`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("materialRequest")
      .values({
        id: materialRequestId,
        companyId: company.companyId,
        locationId: company.locationId,
        itemId: company.partId,
        quantity: 20,
        createdBy: USER
      })
      .execute()
  );
  const args = {
    companyId: company.companyId,
    userId: USER,
    materialRequestId
  };
  const first = await requestPurchaseForMaterialRequest(company.db, args);
  expect(first).toMatchObject({ ok: true, created: true });
  const id = (first as { id: string }).id;
  unwrap(await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] }));

  expect(await requestPurchaseForMaterialRequest(company.db, args)).toEqual({
    ok: true,
    id,
    created: false
  });
  expect(
    await hasOpenPurchaseRequisition(company.db, {
      companyId: company.companyId,
      materialRequestId
    })
  ).toBe(true);

  // Received while the request is still open: a second ask buys nothing more.
  await company.db
    .updateTable("purchaseRequisition")
    .set({ status: "Received" })
    .where("id", "=", id)
    .execute();
  expect(await requestPurchaseForMaterialRequest(company.db, args)).toEqual({
    ok: true,
    id,
    created: false
  });
});

test("a requisition with no supplier is refused, and ordering it later works once one is chosen", async ({
  as,
  company
}) => {
  await boughtPart(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ preferredSupplierId: null })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );

  const placed = unwrap(
    await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] })
  );
  expect(placed).toMatchObject({
    ordered: [],
    refused: [{ id, message: expect.stringContaining("Choose a supplier") }]
  });
  expect(await purchaseOrderLines(company)).toEqual([]);
});

test("a dismissed requisition shows its reason, and only the requester cancels", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const dismissed = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 20))
  );
  const cancelled = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 10))
  );

  unwrap(
    await dismissPurchaseRequisitions(as.employee(BUYER), {
      ids: [dismissed.id],
      reason: "Plenty in stock at the other site"
    })
  );
  const notMine = await cancelPurchaseRequisition(
    as.employee(SUPERVISOR, { userId: `${company.prefix}-someone-else` }),
    { id: cancelled.id }
  );
  expect(notMine).toBeRefused({ category: "conflict" });
  unwrap(
    await cancelPurchaseRequisition(as.employee(SUPERVISOR), {
      id: cancelled.id
    })
  );

  const mine = unwrap(
    await getMyPurchaseRequisitions(as.employee(SUPERVISOR), {})
  );
  expect(
    mine.map(({ id, status, dismissedReason }) => ({
      id,
      status,
      dismissedReason
    }))
  ).toEqual(
    expect.arrayContaining([
      {
        id: dismissed.id,
        status: "Dismissed",
        dismissedReason: "Plenty in stock at the other site"
      },
      { id: cancelled.id, status: "Cancelled", dismissedReason: null }
    ])
  );
});

test("a requester reads their own requisition, purchasing reads any, and no one else can", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), ask(company, 25))
  );
  const someoneElse = { userId: `${company.prefix}-someone-else` };

  expect(
    unwrap(await getPurchaseRequisition(as.employee(SUPERVISOR), { id }))
  ).toMatchObject({ id, quantity: 25, status: "Open", purchaseOrderId: null });
  expect(
    unwrap(
      await getPurchaseRequisition(as.employee(VIEWER, someoneElse), { id })
    )
  ).toMatchObject({ id });
  const refused = await getPurchaseRequisition(
    as.employee(SUPERVISOR, someoneElse),
    { id }
  );
  expect(refused).toBeRefused({ category: "notFound" });
});

test("a requester changes their open requisition until it is ordered", async ({
  as,
  company
}) => {
  await boughtPart(company);
  const { id } = unwrap(
    await createPurchaseRequisition(as.employee(SUPERVISOR), {
      ...ask(company, 25),
      note: "For line 2"
    })
  );

  const changed = unwrap(
    await updatePurchaseRequisition(as.employee(SUPERVISOR), {
      id,
      quantity: 30,
      note: null
    })
  );
  expect(changed).toMatchObject({
    id,
    quantity: 30,
    neededBy: "2093-02-01",
    note: null
  });
  const notMine = await updatePurchaseRequisition(
    as.employee(SUPERVISOR, { userId: `${company.prefix}-someone-else` }),
    { id, quantity: 1 }
  );
  expect(notMine).toBeRefused({ category: "conflict" });

  unwrap(await orderPurchaseRequisitions(as.employee(BUYER), { ids: [id] }));
  const ordered = await updatePurchaseRequisition(as.employee(SUPERVISOR), {
    id,
    quantity: 40
  });
  expect(ordered).toBeRefused({ category: "conflict" });
  const [line] = await purchaseOrderLines(company);
  // 30 each is 3 boxes: the order took the changed quantity
  expect(line).toMatchObject({ purchaseQuantity: 3 });
});
