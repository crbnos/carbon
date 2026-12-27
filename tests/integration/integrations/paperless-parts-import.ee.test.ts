// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Importing a Paperless Parts quote writes item and quote methods. Each method
// it writes is stamped as one Sync commit in the same transaction as its rows,
// so an editor holding the method's older revision gets a conflict, and a write
// refused part-way leaves neither rows nor a revision.

import { insertQuoteLines } from "@carbon/ee/paperless-parts";
import type {
  QuoteComponent,
  QuoteItem
} from "@packages/ee/src/paperless-parts/lib/client";
import { type Company, seed, USER } from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

/** A quote of the company's customer, and a Paperless Parts item for it: a
 *  made assembly with one operation, a made sub-assembly with its own
 *  operation, and a bought part. Export controlled, so no file is fetched. */
async function paperlessQuote(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  const quoteId = id("quote");
  await seed(company, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const component = (
    componentId: number,
    key: string,
    rest: Partial<QuoteComponent>
  ): QuoteComponent =>
    ({
      id: componentId,
      part_uuid: id(`uuid-${key}`),
      part_number: id(key),
      revision: "A",
      description: key,
      export_controlled: true,
      ...rest
    }) as QuoteComponent;
  const operation = (name: string) => ({
    category: "operation",
    name: id(name),
    position: 1,
    setup_time: 0.5,
    runtime: 0.25
  });

  const quoteItem = {
    id: 1,
    type: "automatic",
    export_controlled: true,
    components: [
      component(1, "PP-ASSY", {
        is_root_component: true,
        obtain_method: "made",
        shop_operations: [operation("Mill")],
        children: [
          { child_id: 2, quantity: 2 },
          { child_id: 3, quantity: 3 }
        ],
        quantities: [{ quantity: 10, unit_price: 5, lead_time: 3 }]
      } as Partial<QuoteComponent>),
      component(2, "PP-SUB", {
        is_root_component: false,
        parent_ids: [1],
        obtain_method: "made",
        shop_operations: [operation("Weld")]
      } as Partial<QuoteComponent>),
      component(3, "PP-BUY", {
        is_root_component: false,
        parent_ids: [1],
        obtain_method: "purchased"
      } as Partial<QuoteComponent>)
    ]
  } as unknown as QuoteItem;

  return { quoteId, quoteItem };
}

function importQuote(
  db: Db,
  company: Company,
  quote: Awaited<ReturnType<typeof paperlessQuote>>,
  client: Parameters<typeof insertQuoteLines>[0]
) {
  return insertQuoteLines(client, db, {
    quoteId: quote.quoteId,
    opportunityId: undefined,
    locationId: company.locationId,
    companyId: company.companyId,
    createdBy: USER,
    quoteItems: [quote.quoteItem],
    defaultMethodType: "Pull from Inventory",
    defaultTrackingType: "Inventory"
  });
}

/** The quote's root method and what was written to its tree. */
async function quoteMethod(db: Db, company: Company, quoteId: string) {
  const root = await db
    .selectFrom("quoteMakeMethod")
    .innerJoin("quoteLine", "quoteLine.id", "quoteMakeMethod.quoteLineId")
    .select(["quoteMakeMethod.id", "quoteMakeMethod.revision"])
    .where("quoteLine.quoteId", "=", quoteId)
    .where("quoteMakeMethod.parentMaterialId", "is", null)
    .where("quoteMakeMethod.companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const operations = await db
    .selectFrom("quoteOperation")
    .innerJoin(
      "quoteMakeMethod",
      "quoteMakeMethod.id",
      "quoteOperation.quoteMakeMethodId"
    )
    .select(["quoteOperation.description", "quoteMakeMethod.parentMaterialId"])
    .where("quoteOperation.quoteId", "=", quoteId)
    .where("quoteOperation.companyId", "=", company.companyId)
    .orderBy("quoteOperation.description")
    .execute();
  const materials = await db
    .selectFrom("quoteMaterial")
    .select(["description", "methodType", "quantity"])
    .where("quoteId", "=", quoteId)
    .where("companyId", "=", company.companyId)
    .orderBy("description")
    .execute();
  const revisions = await db
    .selectFrom("methodRevision")
    .select(["source", "revision", "message"])
    .where("quoteMakeMethodId", "=", root.id)
    .where("companyId", "=", company.companyId)
    .execute();
  return { root, operations, materials, revisions };
}

test("an imported quote line's method is written as one Sync commit on its root method", async ({
  db,
  client,
  company
}) => {
  const quote = await paperlessQuote(company);

  await importQuote(db, company, quote, client);

  const id = (key: string) => `${company.prefix}-${key}`;
  const { root, operations, materials, revisions } = await quoteMethod(
    db,
    company,
    quote.quoteId
  );
  expect(operations).toEqual([
    { description: id("Mill"), parentMaterialId: null },
    { description: id("Weld"), parentMaterialId: expect.any(String) }
  ]);
  expect(
    materials.map(({ description, methodType }) => ({
      description,
      methodType
    }))
  ).toEqual([
    { description: id("PP-BUY"), methodType: "Pull from Inventory" },
    { description: id("PP-SUB"), methodType: "Make to Order" }
  ]);
  expect(revisions).toEqual([
    {
      source: "Sync",
      revision: root.revision,
      message: "Imported from Paperless Parts"
    }
  ]);
});

test("an imported part's item method is written as one Sync commit", async ({
  db,
  client,
  company
}) => {
  const quote = await paperlessQuote(company);

  await importQuote(db, company, quote, client);

  const assembly = await db
    .selectFrom("makeMethod")
    .innerJoin("item", "item.id", "makeMethod.itemId")
    .select(["makeMethod.id", "makeMethod.revision"])
    .where("item.readableId", "=", `${company.prefix}-PP-ASSY`)
    .where("item.companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const rows = await db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", assembly.id)
    .where("companyId", "=", company.companyId)
    .execute();
  const revisions = await db
    .selectFrom("methodRevision")
    .select(["source", "revision"])
    .where("makeMethodId", "=", assembly.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(rows).toHaveLength(1);
  expect(revisions).toEqual([{ source: "Sync", revision: assembly.revision }]);
});

test("a quote method write refused part-way leaves no method rows and no revision", async ({
  connect,
  client,
  company
}) => {
  const quote = await paperlessQuote(company);
  // One connection: the refusing view exists on its session only.
  const db = await connect();

  await withRefusedWrites(
    db,
    "quoteMaterial",
    sql`"companyId" = ${sql.lit(company.companyId)}`,
    () => importQuote(db, company, quote, client)
  );

  const { root, operations, materials, revisions } = await quoteMethod(
    db,
    company,
    quote.quoteId
  );
  expect({ operations, materials, revisions, revision: root.revision }).toEqual(
    { operations: [], materials: [], revisions: [], revision: 0 }
  );
});
