// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Request Quote: one
// draft RFQ per set of suppliers, in one transaction.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectOk, expectRefusal, valueIn } from "@carbon/testing/result";
import { pageClaims } from "@tests/helpers/page-claims";
import { type Buyer, createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

// community edition the other tests run (vitest.config.ts).

const purchasing = await import("~/modules/purchasing/purchasing.server");
const service = await import("~/modules/purchasing/purchasing.service");

async function secondSupplierAndSequence(f: Buyer) {
  const second = `${f.ids.supplier}-2`;
  await sql`
    INSERT INTO "supplier" (id, name, "readableId", "companyId", "createdBy")
    VALUES (${second}, 'Two', 'S2', ${f.companyId}, 'system')
  `.execute(f.db);
  await sql`
    INSERT INTO "sequence" ("table", name, prefix, size, step, next, "companyId")
    VALUES ('purchasingRfq', 'RFQ', 'RFQ', 6, 1, 0, ${f.companyId})
    ON CONFLICT DO NOTHING
  `.execute(f.db);
  return second;
}

test("Request Quote makes one draft RFQ per supplier", async ({ db }) => {
  const buyer = await createBuyer(db);
  const second = await secondSupplierAndSequence(buyer);
  const otherItem = `${buyer.ids.item}-2`;
  await sql`
      INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem", "defaultMethodType",
        "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
      VALUES (${otherItem}, 'P-2', 'Part 2', 'Part', 'Buy', 'Pull from Inventory', 'Inventory', 'EA',
        ${buyer.companyId}, 'system')
    `.execute(db);
  // The second supplier sells the part in boxes of 10.
  await sql`
      INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
      VALUES ('BX', 'Box', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      INSERT INTO "supplierPart" ("itemId", "supplierId", "supplierUnitOfMeasureCode",
        "conversionFactor", "companyId", "createdBy")
      VALUES (${otherItem}, ${second}, 'BX', 10, ${buyer.companyId}, 'system')
    `.execute(db);

  const result = await purchasing.requestQuoteFromItem(
    buyer.contextAs("system"),
    {
      lines: [
        {
          itemId: buyer.ids.item,
          quantity: 3,
          supplierIds: [buyer.ids.supplier]
        },
        { itemId: otherItem, quantity: 40, supplierIds: [second] }
      ]
    }
  );

  expectOk(result);
  expect(valueIn(result)?.rfqs).toHaveLength(2);

  const rows = await db
    .selectFrom("purchasingRfq")
    .innerJoin(
      "purchasingRfqSupplier",
      "purchasingRfqSupplier.purchasingRfqId",
      "purchasingRfq.id"
    )
    .innerJoin(
      "purchasingRfqLine",
      "purchasingRfqLine.purchasingRfqId",
      "purchasingRfq.id"
    )
    .select([
      "purchasingRfq.status",
      "purchasingRfqSupplier.supplierId",
      "purchasingRfqLine.itemId",
      "purchasingRfqLine.quantity",
      "purchasingRfqLine.purchaseUnitOfMeasureCode"
    ])
    .where("purchasingRfq.companyId", "=", buyer.companyId)
    .orderBy("purchasingRfqLine.itemId")
    .execute();
  expect(rows).toEqual([
    {
      status: "Draft",
      supplierId: buyer.ids.supplier,
      itemId: buyer.ids.item,
      quantity: [3],
      purchaseUnitOfMeasureCode: "EA"
    },
    {
      status: "Draft",
      supplierId: second,
      itemId: otherItem,
      quantity: [4],
      purchaseUnitOfMeasureCode: "BX"
    }
  ]);
});

test("Request Quote rounds the quantity and keeps a service at EA, 1:1", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  await secondSupplierAndSequence(buyer);
  const service = `${buyer.ids.item}-service`;
  await sql`
      INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
      VALUES ('HR', 'Hour', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem", "defaultMethodType",
        "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
      VALUES (${service}, 'SV-1', 'Service', 'Service', 'Buy', 'Pull from Inventory', 'Non-Inventory',
        'HR', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      INSERT INTO "supplierPart" ("itemId", "supplierId", "supplierUnitOfMeasureCode",
        "conversionFactor", "companyId", "createdBy")
      VALUES (${service}, ${buyer.ids.supplier}, 'HR', 8, ${buyer.companyId}, 'system')
    `.execute(db);

  const result = await purchasing.requestQuoteFromItem(
    buyer.contextAs("system"),
    {
      lines: [
        { itemId: service, quantity: 2, supplierIds: [buyer.ids.supplier] },
        {
          itemId: buyer.ids.item,
          quantity: 0.1 * 3,
          supplierIds: [buyer.ids.supplier]
        }
      ]
    }
  );
  expectOk(result);

  const lines = await db
    .selectFrom("purchasingRfqLine")
    .select([
      "itemId",
      "quantity",
      "purchaseUnitOfMeasureCode",
      "conversionFactor"
    ])
    .where("companyId", "=", buyer.companyId)
    .orderBy("order")
    .execute();
  expect(lines).toEqual([
    {
      itemId: service,
      quantity: [2],
      purchaseUnitOfMeasureCode: "EA",
      conversionFactor: 1
    },
    {
      itemId: buyer.ids.item,
      quantity: [0.3],
      purchaseUnitOfMeasureCode: "EA",
      conversionFactor: 1
    }
  ]);
});

test("Request Quote refuses another company's location", async ({ db }) => {
  const buyer = await createBuyer(db);
  await secondSupplierAndSequence(buyer);
  const foreign = `${buyer.ids.supplier}-location`;
  await sql`
      INSERT INTO "location" (id, name, "addressLine1", city, "stateProvince", "postalCode",
        "countryCode", timezone, "companyId", "createdBy")
      VALUES (${foreign}, 'Foreign', '1 Main', 'City', 'ST', '00000', 'US', 'UTC',
        ${buyer.otherCompanyId}, 'system')
    `.execute(db);

  const result = await purchasing.requestQuoteFromItem(
    buyer.contextAs("system"),
    {
      locationId: foreign,
      lines: [
        {
          itemId: buyer.ids.item,
          quantity: 1,
          supplierIds: [buyer.ids.supplier]
        }
      ]
    }
  );

  expect(expectRefusal(result)).toMatchObject({
    category: "validation",
    message: "Item, supplier or location not found"
  });
  const rfqs = await db
    .selectFrom("purchasingRfq")
    .select("id")
    .where("companyId", "=", buyer.companyId)
    .execute();
  expect(rfqs).toEqual([]);
});

test("Request Quote rolls back the RFQs it made when a later one fails", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  const second = await secondSupplierAndSequence(buyer);

  // The second RFQ names one supplier twice, which its unique key refuses
  // after both RFQs are written, so the RFQ rows must roll back.
  await expect(
    service.insertRequestQuoteRfqs(db, {
      companyId: buyer.companyId,
      userId: "system",
      rfqDate: "2026-11-10",
      groups: [
        {
          supplierIds: [buyer.ids.supplier],
          lines: [
            {
              itemId: buyer.ids.item,
              quantity: 1,
              supplierIds: [buyer.ids.supplier]
            }
          ]
        },
        {
          supplierIds: [second, second],
          lines: [
            { itemId: buyer.ids.item, quantity: 1, supplierIds: [second] }
          ]
        }
      ]
    })
  ).rejects.toMatchObject({
    code: "23505",
    cause: { constraint: "purchasingRfqSupplier_unique" }
  });

  const rfqs = await db
    .selectFrom("purchasingRfq")
    .select("id")
    .where("companyId", "=", buyer.companyId)
    .execute();
  expect(rfqs).toEqual([]);
});

test("Request Quote reads the parts to buy from the real method tree", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  const top = `${buyer.ids.item}-top`;
  const part = `${buyer.ids.item}-bought`;
  // Inserted with the triggers on: they add the make method and the item cost
  // that the method tree joins.
  await sql`
      INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem", "defaultMethodType",
        "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy") VALUES
        (${top}, 'TOP-1', 'Top', 'Part', 'Make', 'Make to Order', 'Inventory', 'EA', ${buyer.companyId}, 'system'),
        (${part}, 'BUY-1', 'Bought', 'Part', 'Buy', 'Pull from Inventory', 'Inventory', 'EA', ${buyer.companyId}, 'system')
    `.execute(db);
  const method = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", top)
    .executeTakeFirstOrThrow();
  await sql`
      INSERT INTO "methodMaterial" ("makeMethodId", "itemId", "itemType", quantity, "methodType",
        "unitOfMeasureCode", "companyId", "createdBy")
      VALUES (${method.id}, ${part}, 'Part', 3, 'Pull from Inventory', 'EA', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      INSERT INTO "supplierPart" ("itemId", "supplierId", "companyId", "createdBy")
      VALUES (${part}, ${buyer.ids.supplier}, ${buyer.companyId}, 'system')
    `.execute(db);

  const result = await purchasing.getRequestQuoteRows(
    buyer.contextAs("system"),
    {
      itemId: top
    }
  );

  expectOk(result);
  expect(valueIn(result)?.rows).toMatchObject([
    {
      itemId: part,
      quantity: 3,
      usedIn: ["TOP-1"],
      defaultSupplierId: buyer.ids.supplier
    }
  ]);
});

test("Request Quote refuses another company's supplier and creates nothing", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  await secondSupplierAndSequence(buyer);
  const foreign = `${buyer.ids.supplier}-foreign`;
  await sql`
      INSERT INTO "supplier" (id, name, "readableId", "companyId", "createdBy")
      VALUES (${foreign}, 'Foreign', 'F1', ${buyer.otherCompanyId}, 'system')
    `.execute(db);

  const result = await purchasing.requestQuoteFromItem(
    buyer.contextAs("system"),
    {
      lines: [
        {
          itemId: buyer.ids.item,
          quantity: 1,
          supplierIds: [buyer.ids.supplier]
        },
        { itemId: buyer.ids.item, quantity: 1, supplierIds: [foreign] }
      ]
    }
  );

  expect(expectRefusal(result)).toMatchObject({
    category: "validation",
    message: "Item, supplier or location not found"
  });
  const rfqs = await db
    .selectFrom("purchasingRfq")
    .select("id")
    .where("companyId", "=", buyer.companyId)
    .execute();
  expect(rfqs).toEqual([]);
});

test("Request Quote rows need the item's page as well as purchasing", async ({
  client,
  db
}) => {
  const buyer = await createBuyer(db);
  // The item's own page (Parts for a part) is checked in `run`.
  const buyerOnly = createServiceContext({
    actor: {
      type: "user",
      role: "employee",
      userId: "pgtest-buyer",
      permissions: pageClaims({
        purchasing: {
          view: [buyer.companyId],
          create: [buyer.companyId],
          update: [buyer.companyId],
          delete: []
        }
      })
    },
    company: { id: buyer.companyId, groupId: buyer.groupId },
    caller: client,
    system: () => client,
    pg: () => db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

  const result = await purchasing.getRequestQuoteRows(buyerOnly, {
    itemId: buyer.ids.item
  });
  expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
});
