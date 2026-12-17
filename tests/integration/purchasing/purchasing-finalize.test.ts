// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  finalizePurchasingRfq,
  finalizeSupplierQuote
} from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";

// One company with two suppliers, one bought part, a Draft RFQ for it and a
// supplier quote with two price breaks (purchase unit = 2 inventory units).
async function createOrder(db: Db) {
  const p = testId();
  const companyId = `${p}-company`;
  const ids = {
    rfq: `${p}-rfq`,
    quote: `${p}-quote`,
    quoteLine: `${p}-quote-line`,
    item: `${p}-item`,
    supplier: `${p}-s1`
  };

  await seedBatch({ db }, async (trx) => {
    await sql`
      INSERT INTO "companyGroup" (id, name, "createdBy") VALUES (${`${p}-group`}, ${p}, 'system');
    `.execute(trx);
    await sql`
      INSERT INTO "company" (id, name, "companyGroupId", "baseCurrencyCode")
      VALUES (${companyId}, ${p}, ${`${p}-group`}, 'USD')
    `.execute(trx);
    await sql`
      INSERT INTO "sequence" ("table", name, prefix, "companyId")
      VALUES ('supplierQuote', 'Supplier quote', 'PFT-', ${companyId})
    `.execute(trx);
    await sql`
      INSERT INTO "supplier" (id, name, "readableId", "companyId", "createdBy") VALUES
        (${ids.supplier}, 'One', 'S1', ${companyId}, 'system'),
        (${`${p}-s2`}, 'Two', 'S2', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
      VALUES ('EA', 'Each', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem", "defaultMethodType",
        "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
      VALUES (${ids.item}, 'P-1', 'Part', 'Part', 'Buy', 'Pull from Inventory', 'Inventory', 'EA',
        ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "purchasingRfq" (id, "rfqId", "rfqDate", "companyId", "createdBy")
      VALUES (${ids.rfq}, 'RFQ-T', '2026-10-01', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "purchasingRfqSupplier" ("purchasingRfqId", "supplierId", "companyId", "createdBy") VALUES
        (${ids.rfq}, ${ids.supplier}, ${companyId}, 'system'),
        (${ids.rfq}, ${`${p}-s2`}, ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "purchasingRfqLine" (id, "purchasingRfqId", "itemId", description, quantity,
        "purchaseUnitOfMeasureCode", "inventoryUnitOfMeasureCode", "companyId", "createdBy")
      VALUES (${`${p}-rfq-line`}, ${ids.rfq}, ${ids.item}, 'Part', '{1,10}', 'EA', 'EA', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "supplierInteraction" (id, "companyId", "supplierId")
      VALUES (${`${p}-interaction`}, ${companyId}, ${ids.supplier})
    `.execute(trx);
    await sql`
      INSERT INTO "supplierQuote" (id, "supplierQuoteId", "supplierId", "supplierInteractionId", status, "companyId", "createdBy")
      VALUES (${ids.quote}, 'PFT-X', ${ids.supplier}, ${`${p}-interaction`}, 'Draft', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "supplierQuoteLine" (id, "supplierQuoteId", "itemId", description, quantity,
        "conversionFactor", "companyId", "createdBy")
      VALUES (${ids.quoteLine}, ${ids.quote}, ${ids.item}, 'Part', '{1,10}', 2, ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "supplierQuoteLinePrice" ("supplierQuoteId", "supplierQuoteLineId", quantity,
        "supplierUnitPrice", "leadTime", "companyId", "createdBy") VALUES
        (${ids.quote}, ${ids.quoteLine}, 1, 10, 5, ${companyId}, 'system'),
        (${ids.quote}, ${ids.quoteLine}, 10, 8, 5, ${companyId}, 'system')
    `.execute(trx);
  });

  return {
    db,
    companyId,
    ids,
    ctx: { db, companyId, userId: "system" }
  };
}

const count = async (
  f: Awaited<ReturnType<typeof createOrder>>,
  table: "supplierQuote" | "supplierQuoteLine" | "supplierPartPrice"
) =>
  Number(
    (
      await f.db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll().as("n"))
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).n
  );

test("an RFQ is finalized once", async ({ db }) => {
  const order = await createOrder(db);
  const quotesBefore = await count(order, "supplierQuote");
  const first = await invokePosting(
    order.ctx,
    "finalize-purchasing-rfq",
    { rfqId: order.ids.rfq },
    finalizePurchasingRfq
  );
  expect(first.error).toBeNull();
  expect(first.data?.quotes).toHaveLength(2);
  expect(await count(order, "supplierQuote")).toBe(quotesBefore + 2);
  // One line per quote for the RFQ's one line, plus the fixture quote's own.
  expect(await count(order, "supplierQuoteLine")).toBe(3);

  const rfq = await order.db
    .selectFrom("purchasingRfq")
    .select("status")
    .where("id", "=", order.ids.rfq)
    .executeTakeFirstOrThrow();
  expect(rfq.status).toBe("Requested");

  // A repeated request finds it Requested and creates nothing.
  const second = await invokePosting(
    order.ctx,
    "finalize-purchasing-rfq",
    { rfqId: order.ids.rfq },
    finalizePurchasingRfq
  );
  expect(second.error?.status).toBe(400);
  expect(await count(order, "supplierQuote")).toBe(quotesBefore + 2);
});

test("another company's RFQ is not found", async ({ db }) => {
  const order = await createOrder(db);
  const other = {
    db: order.db,
    companyId: "another-company",
    userId: "system"
  };
  const result = await invokePosting(
    other,
    "finalize-purchasing-rfq",
    { rfqId: order.ids.rfq },
    finalizePurchasingRfq
  );
  expect(result.error?.status).toBe(404);
  expect(await count(order, "supplierQuote")).toBe(1);
});

test("a supplier quote's prices become the supplier's price list", async ({
  db
}) => {
  const order = await createOrder(db);
  const result = await invokePosting(
    order.ctx,
    "finalize-supplier-quote",
    {
      supplierQuoteId: order.ids.quote
    },
    finalizeSupplierQuote
  );
  expect(result.error).toBeNull();

  const part = await order.db
    .selectFrom("supplierPart")
    .select(["id", "supplierUnitPrice", "minimumOrderQuantity"])
    .where("itemId", "=", order.ids.item)
    .where("supplierId", "=", order.ids.supplier)
    .executeTakeFirstOrThrow();
  // The lowest quoted price, as quoted: per purchase unit (2 inventory
  // units to one), not divided down to an inventory unit.
  expect(Number(part.supplierUnitPrice)).toBe(8);
  expect(Number(part.minimumOrderQuantity)).toBe(10);

  const breaks = await order.db
    .selectFrom("supplierPartPrice")
    .select(["quantity", "supplierUnitPrice", "leadTime", "sourceDocumentId"])
    .where("supplierPartId", "=", part.id)
    .orderBy("quantity")
    .execute();
  expect(
    breaks.map((b) => [Number(b.quantity), Number(b.supplierUnitPrice)])
  ).toEqual([
    [1, 10],
    [10, 8]
  ]);
  expect(breaks.every((b) => b.sourceDocumentId === order.ids.quote)).toBe(
    true
  );

  // Finalizing again rewrites the same breaks rather than adding more.
  await invokePosting(
    order.ctx,
    "finalize-supplier-quote",
    { supplierQuoteId: order.ids.quote },
    finalizeSupplierQuote
  );
  expect(await count(order, "supplierPartPrice")).toBe(2);
});

test("a quote in the supplier's currency is recorded in that currency", async ({
  db
}) => {
  const order = await createOrder(db);
  await order.db
    .updateTable("supplierQuote")
    .set({ currencyCode: "EUR", exchangeRate: 0.8 })
    .where("id", "=", order.ids.quote)
    .execute();

  const result = await invokePosting(
    order.ctx,
    "finalize-supplier-quote",
    {
      supplierQuoteId: order.ids.quote
    },
    finalizeSupplierQuote
  );
  expect(result.error).toBeNull();

  const part = await order.db
    .selectFrom("supplierPart")
    .select(["currencyCode", "supplierUnitPrice"])
    .where("itemId", "=", order.ids.item)
    .where("supplierId", "=", order.ids.supplier)
    .executeTakeFirstOrThrow();
  expect(part.currencyCode).toBe("EUR");
  expect(Number(part.supplierUnitPrice)).toBe(8);
});

test("an existing part keeps its currency and gets the quote converted into it", async ({
  db
}) => {
  const order = await createOrder(db);
  await order.db
    .updateTable("supplierQuote")
    .set({ currencyCode: "EUR", exchangeRate: 0.8 })
    .where("id", "=", order.ids.quote)
    .execute();
  await order.db
    .insertInto("supplierPart")
    .values({
      itemId: order.ids.item,
      supplierId: order.ids.supplier,
      currencyCode: "USD",
      supplierUnitPrice: 99,
      companyId: order.companyId,
      createdBy: "system"
    })
    .execute();

  const result = await invokePosting(
    order.ctx,
    "finalize-supplier-quote",
    {
      supplierQuoteId: order.ids.quote
    },
    finalizeSupplierQuote
  );
  expect(result.error).toBeNull();

  const part = await order.db
    .selectFrom("supplierPart")
    .select(["id", "currencyCode", "supplierUnitPrice"])
    .where("itemId", "=", order.ids.item)
    .where("supplierId", "=", order.ids.supplier)
    .executeTakeFirstOrThrow();
  // 8 EUR at 0.8 EUR per USD.
  expect(part.currencyCode).toBe("USD");
  expect(Number(part.supplierUnitPrice)).toBe(10);

  const breaks = await order.db
    .selectFrom("supplierPartPrice")
    .select(["quantity", "supplierUnitPrice"])
    .where("supplierPartId", "=", part.id)
    .orderBy("quantity")
    .execute();
  expect(
    breaks.map((b) => [Number(b.quantity), Number(b.supplierUnitPrice)])
  ).toEqual([
    [1, 12.5],
    [10, 10]
  ]);
});

test("a line without a price and lead time finalizes nothing", async ({
  db
}) => {
  const order = await createOrder(db);
  await order.db
    .updateTable("supplierQuoteLinePrice")
    .set({ leadTime: 0 })
    .where("supplierQuoteId", "=", order.ids.quote)
    .execute();

  const result = await invokePosting(
    order.ctx,
    "finalize-supplier-quote",
    {
      supplierQuoteId: order.ids.quote
    },
    finalizeSupplierQuote
  );
  expect(result.error?.status).toBe(400);
  expect(result.error?.message).toContain("P-1");

  const quote = await order.db
    .selectFrom("supplierQuote")
    .select("status")
    .where("id", "=", order.ids.quote)
    .executeTakeFirstOrThrow();
  expect(quote.status).toBe("Draft");
  expect(await count(order, "supplierPartPrice")).toBe(0);
});
