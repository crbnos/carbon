// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local stack (SUPABASE_DB_URL and the PostgREST `crbn up`
// started); skipped without one. The sales operations write as the system
// with ids from the caller's body, so each must refuse another company's rows.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { sql } from "kysely";
import * as sales from "~/modules/sales/sales.server";
import { seed } from "./fixtures/company";
import { type Db, testId, hasLocalDatabase } from "./fixtures/database";
import { localServiceRoleClient } from "./fixtures/supabase";
import { expect, test } from "./test";

const client = hasLocalDatabase ? localServiceRoleClient() : null;

// Two companies, in groups of their own, each with a customer, a part and a
// sales RFQ of one line.
async function createRfq(db: Db) {
  const p = testId();
  const company = (key: "own" | "other") => ({
    id: `${p}-${key}`,
    groupId: `${p}-${key}-group`,
    customer: `${p}-${key}-customer`,
    item: `${p}-${key}-item`,
    rfq: `${p}-${key}-rfq`,
    line: `${p}-${key}-line`
  });
  const own = company("own");
  const other = company("other");

  await seed({ db }, async (trx) => {
    for (const c of [own, other]) {
      await sql`
        INSERT INTO "companyGroup" (id, name, "createdBy") VALUES (${c.groupId}, ${c.id}, 'system')
      `.execute(trx);
      await sql`
        INSERT INTO "company" (id, name, "companyGroupId", "baseCurrencyCode")
        VALUES (${c.id}, ${c.id}, ${c.groupId}, 'USD')
      `.execute(trx);
      await sql`
        INSERT INTO "customer" (id, name, "companyId", "createdBy")
        VALUES (${c.customer}, 'Customer', ${c.id}, 'system')
      `.execute(trx);
      await sql`
        INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
        VALUES ('EA', 'Each', ${c.id}, 'system')
      `.execute(trx);
      await sql`
        INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem",
          "defaultMethodType", "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
        VALUES (${c.item}, 'P-1', 'Part', 'Part', 'Make', 'Make to Order', 'Inventory', 'EA',
          ${c.id}, 'system')
      `.execute(trx);
      await sql`
        INSERT INTO "salesRfq" (id, "rfqId", "customerId", "companyId", "createdBy")
        VALUES (${c.rfq}, 'RFQ-T', ${c.customer}, ${c.id}, 'system')
      `.execute(trx);
      await sql`
        INSERT INTO "salesRfqLine" (id, "salesRfqId", "customerPartId", "unitOfMeasureCode",
          "companyId", "createdBy")
        VALUES (${c.line}, ${c.rfq}, 'CP-1', 'EA', ${c.id}, 'system')
      `.execute(trx);
    }
  });

  return {
    db,
    own,
    other,
    ctx: createServiceContext({
      actor: { type: "system", onBehalfOf: "system" },
      company: { id: own.id, groupId: own.groupId },
      caller: client!,
      system: () => client!,
      pg: () => db,
      kv: () => {
        throw new Error("No operation here reads the cache");
      }
    }),
    lineItem: async (lineId: string) =>
      (
        await db
          .selectFrom("salesRfqLine")
          .select("itemId")
          .where("id", "=", lineId)
          .executeTakeFirstOrThrow()
      ).itemId,
    customerParts: () =>
      db
        .selectFrom("customerPartToItem")
        .select(["customerId", "itemId", "customerPartId"])
        .where("companyId", "in", [own.id, other.id])
        .execute()
  };
}

test("an RFQ line maps to the company's item and records the customer's part", async ({
  client,
  db
}) => {
  const rfq = await createRfq(db);
  const result = await sales.mapSalesRfqLines(rfq.ctx, {
    rfqId: rfq.own.rfq,
    customerId: rfq.own.customer,
    mappings: [
      {
        lineId: rfq.own.line,
        action: "map",
        itemId: rfq.own.item,
        customerPartId: "CP-1"
      }
    ]
  });

  expect(result.error).toBeNull();
  expect(result.data?.failed).toBe(0);
  expect(await rfq.lineItem(rfq.own.line)).toBe(rfq.own.item);
  expect(await rfq.customerParts()).toEqual([
    {
      customerId: rfq.own.customer,
      itemId: rfq.own.item,
      customerPartId: "CP-1"
    }
  ]);
});

test("mapping refuses a line of another RFQ", async ({ client, db }) => {
  const rfq = await createRfq(db);
  const result = await sales.mapSalesRfqLines(rfq.ctx, {
    rfqId: rfq.own.rfq,
    mappings: [{ lineId: rfq.other.line, action: "map", itemId: rfq.own.item }]
  });

  expect(result.error).toMatchObject({ category: "notFound" });
  expect(await rfq.lineItem(rfq.other.line)).toBeNull();
});

test("mapping refuses another company's item", async ({ client, db }) => {
  const rfq = await createRfq(db);
  const result = await sales.mapSalesRfqLines(rfq.ctx, {
    rfqId: rfq.own.rfq,
    mappings: [{ lineId: rfq.own.line, action: "map", itemId: rfq.other.item }]
  });

  expect(result.error).toMatchObject({ category: "notFound" });
  expect(await rfq.lineItem(rfq.own.line)).toBeNull();
});

test("mapping refuses another company's customer before writing", async ({
  client,
  db
}) => {
  const rfq = await createRfq(db);
  const result = await sales.mapSalesRfqLines(rfq.ctx, {
    rfqId: rfq.own.rfq,
    customerId: rfq.other.customer,
    mappings: [
      {
        lineId: rfq.own.line,
        action: "map",
        itemId: rfq.own.item,
        customerPartId: "CP-1"
      }
    ]
  });

  expect(result.error).toMatchObject({ category: "notFound" });
  expect(await rfq.lineItem(rfq.own.line)).toBeNull();
  expect(await rfq.customerParts()).toEqual([]);
});

test("a customer bank account takes only its own columns from the body", async ({
  client,
  db
}) => {
  const rfq = await createRfq(db);
  const created = await sales.createCustomerBankAccount(rfq.ctx, {
    customerId: rfq.own.customer,
    name: "Operating",
    bankName: "Bank",
    bankAddress: "1 Bank Way",
    countryCode: "US",
    accountNumber: "123456789",
    isPrimary: true,
    active: false,
    createdAt: "2001-01-01T00:00:00Z"
  });
  expect(created.error).toBeNull();

  const row = await rfq.db
    .selectFrom("customerBankAccount")
    .select(["id", "isPrimary", "active", "createdAt"])
    .where("customerId", "=", rfq.own.customer)
    .executeTakeFirstOrThrow();
  expect(row.isPrimary).toBe(false);
  expect(row.active).toBe(true);
  expect(String(row.createdAt)).not.toContain("2001");

  const updated = await sales.updateCustomerBankAccount(rfq.ctx, {
    id: row.id,
    customerId: rfq.own.customer,
    name: "Operating",
    bankName: "Bank",
    bankAddress: "1 Bank Way",
    countryCode: "US",
    accountNumber: "123456789",
    isPrimary: true
  });
  expect(updated.error).toBeNull();
  const after = await rfq.db
    .selectFrom("customerBankAccount")
    .select(["isPrimary"])
    .where("id", "=", row.id)
    .executeTakeFirstOrThrow();
  expect(after.isPrimary).toBe(false);
});
