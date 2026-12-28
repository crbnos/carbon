// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Paperless Parts import writes a quote's or a sales order's lines, and the
// parts, operations and materials under them, one PostgREST call at a time.
// A write that fails stops the import: the job then removes the document, so
// nothing reports success over a half-imported quote. A part the import made
// whose bill of materials did not save is removed too, so the next import
// makes it again instead of reusing it empty.

import {
  createPartFromComponent,
  insertOrderLines,
  insertQuoteLines,
  removeImportedQuote,
  removeImportedSalesOrder
} from "@carbon/ee/paperless-parts";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

type Client = Parameters<typeof insertQuoteLines>[0];
type QuoteItem = Parameters<typeof insertQuoteLines>[1]["quoteItems"][number];
type QuoteComponent = NonNullable<QuoteItem["components"]>[number];

/** Larger than NUMERIC(10, 2) holds once the import turns minutes into seconds. */
const OVERFLOWING_MINUTES = 2_000_000;

/** A quote, in Draft, with no lines yet. */
async function emptyQuote(company: Company) {
  const quoteId = `${company.prefix}-quote`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: company.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return quoteId;
}

/** A sales order with no lines yet. */
async function emptySalesOrder(company: Company) {
  const salesOrderId = `${company.prefix}-so`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return salesOrderId;
}

/** A made part with one cutting operation and one purchased screw, 4 to a
 *  part. Each component skips file downloads (export controlled). */
function bracket(
  company: Company,
  overrides: {
    root?: Partial<QuoteComponent>;
    screwQuantity?: number;
  } = {}
): QuoteItem {
  return {
    type: "automatic",
    export_controlled: true,
    components: [
      {
        id: "1",
        part_uuid: `${company.prefix}-bracket-uuid`,
        part_number: `${company.prefix}-BRACKET`,
        part_name: "Bracket",
        is_root_component: true,
        export_controlled: true,
        type: "manufactured",
        quantities: [{ quantity: 10, unit_price: 12.5, lead_time: 10 }],
        shop_operations: [
          {
            category: "operation",
            name: `${company.prefix} Cut`,
            setup_time: 30,
            runtime: 2,
            position: 1
          } as never
        ],
        children: [{ child_id: 2, quantity: overrides.screwQuantity ?? 4 }],
        ...overrides.root
      },
      {
        id: "2",
        part_uuid: `${company.prefix}-screw-uuid`,
        part_number: `${company.prefix}-SCREW`,
        part_name: "Screw",
        parent_ids: [1],
        export_controlled: true,
        type: "purchased"
      }
    ]
  };
}

const importQuote = (
  client: Client,
  company: Company,
  quoteId: string,
  quoteItems: QuoteItem[]
) =>
  insertQuoteLines(client, {
    quoteId,
    opportunityId: undefined,
    locationId: company.locationId,
    companyId: company.companyId,
    createdBy: USER,
    quoteItems,
    defaultMethodType: "Pull from Inventory",
    defaultTrackingType: "Inventory"
  });

/** What the quote holds, line by line. */
async function quoteContents(company: Company, quoteId: string) {
  const count = async (
    table: "quoteLine" | "quoteLinePrice" | "quoteOperation" | "quoteMaterial"
  ) =>
    (
      await company.db
        .selectFrom(table)
        .select("quoteId")
        .where("quoteId", "=", quoteId)
        .where("companyId", "=", company.companyId)
        .execute()
    ).length;
  return {
    lines: await count("quoteLine"),
    prices: await count("quoteLinePrice"),
    operations: await count("quoteOperation"),
    materials: await count("quoteMaterial")
  };
}

test("a quote import saves each line with its prices, operations and materials", async ({
  client,
  company
}) => {
  const quoteId = await emptyQuote(company);

  await importQuote(client, company, quoteId, [bracket(company)]);

  expect(await quoteContents(company, quoteId)).toEqual({
    lines: 1,
    prices: 1,
    operations: 1,
    materials: 1
  });
});

/** Maps the bracket to the company's assembly, as an earlier import would
 *  have: the import reuses that part, so only the quote's own writes run. */
const bracketAlreadyImported = (company: Company) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "item",
        entityId: company.assemblyId,
        integration: "paperlessPartsId",
        externalId: `${company.prefix}-bracket-uuid`,
        companyId: company.companyId
      })
      .execute()
  );

test.for([
  [
    "operation",
    (company: Company) =>
      bracket(company, {
        root: {
          shop_operations: [
            {
              category: "operation",
              name: `${company.prefix} Cut`,
              setup_time: OVERFLOWING_MINUTES,
              position: 1
            } as never
          ]
        }
      }),
    "Failed to insert quote operation"
  ],
  [
    "price",
    (company: Company) =>
      bracket(company, {
        // quoteLinePrice.leadTime is NUMERIC(10, 5).
        root: { quantities: [{ quantity: 10, unit_price: 1, lead_time: 1e6 }] }
      }),
    "Failed to insert the prices of"
  ],
  [
    "material",
    // NaN reaches PostgREST as null, and quantity is NOT NULL.
    (company: Company) => bracket(company, { screwQuantity: Number.NaN }),
    "Failed to insert a material of"
  ]
] as const)(
  "a quote import whose %s fails to save fails",
  async ([, quoteItem, message], { client, company }) => {
    const quoteId = await emptyQuote(company);
    await bracketAlreadyImported(company);

    await expect(
      importQuote(client, company, quoteId, [quoteItem(company)])
    ).rejects.toThrow(message);
  }
);

test("a part whose bill of materials fails to save is removed, so the next import makes it again", async ({
  client,
  company
}) => {
  const item = bracket(company, { screwQuantity: Number.NaN });
  const [root, screw] = item.components!;
  const componentsIndex = new Map([[2, screw]]);

  await expect(
    createPartFromComponent(client, {
      companyId: company.companyId,
      createdBy: USER,
      component: root as never,
      componentsIndex: componentsIndex as never,
      defaultMethodType: "Pull from Inventory",
      defaultTrackingType: "Inventory"
    })
  ).rejects.toThrow(
    `Failed to create the bill of materials of ${company.prefix}-BRACKET`
  );

  const items = await company.db
    .selectFrom("item")
    .select("readableId")
    .where("readableId", "=", `${company.prefix}-BRACKET`)
    .where("companyId", "=", company.companyId)
    .execute();
  // A mapping left on the removed item would block the next import's own.
  const itemMappings = await company.db
    .selectFrom("externalIntegrationMapping")
    .select("entityId")
    .where("entityType", "=", "item")
    .where("externalId", "=", `${company.prefix}-bracket-uuid`)
    .where("companyId", "=", company.companyId)
    .execute();
  expect({ items, itemMappings }).toEqual({ items: [], itemMappings: [] });

  // The same component, now valid, imports.
  const [validRoot, validScrew] = bracket(company).components!;
  await expect(
    createPartFromComponent(client, {
      companyId: company.companyId,
      createdBy: USER,
      component: validRoot as never,
      componentsIndex: new Map([[2, validScrew]]) as never,
      defaultMethodType: "Pull from Inventory",
      defaultTrackingType: "Inventory"
    })
  ).resolves.toEqual({
    itemId: expect.any(String),
    partId: `${company.prefix}-BRACKET`
  });
});

// A part's mapping is keyed by its readableId, which another company can share.
test("importing a part leaves another company's mapping for the same part number alone", async ({
  client,
  company,
  otherCompany
}) => {
  const partNumber = `${company.prefix}-BRACKET`;
  await seedBatch(otherCompany, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "part",
        entityId: partNumber,
        integration: "paperlessPartsId",
        externalId: `${otherCompany.prefix}-bracket-uuid`,
        companyId: otherCompany.companyId
      })
      .execute()
  );
  const [root, screw] = bracket(company).components!;

  await createPartFromComponent(client, {
    companyId: company.companyId,
    createdBy: USER,
    component: root as never,
    componentsIndex: new Map([[2, screw]]) as never,
    defaultMethodType: "Pull from Inventory",
    defaultTrackingType: "Inventory"
  });

  const theirs = await otherCompany.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("entityType", "=", "part")
    .where("entityId", "=", partNumber)
    .where("companyId", "=", otherCompany.companyId)
    .execute();
  expect(theirs).toEqual([
    { externalId: `${otherCompany.prefix}-bracket-uuid` }
  ]);
});

/** Creates the bracket part, with the screw, in `company`. */
const importBracket = (client: Client, company: Company) => {
  const [root, screw] = bracket(company).components!;
  return createPartFromComponent(client, {
    companyId: company.companyId,
    createdBy: USER,
    component: root as never,
    componentsIndex: new Map([[2, screw]]) as never,
    defaultMethodType: "Pull from Inventory",
    defaultTrackingType: "Inventory"
  });
};

// Deleting an item in Carbon leaves its mapping: nothing cascades to it.
test("a part whose mapped item was deleted imports again, and its mapping moves to the new item", async ({
  client,
  company
}) => {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "item",
        entityId: `${company.prefix}-deleted-item`,
        integration: "paperlessPartsId",
        externalId: `${company.prefix}-bracket-uuid`,
        companyId: company.companyId
      })
      .execute()
  );

  const { itemId } = await importBracket(client, company);

  const mappings = await company.db
    .selectFrom("externalIntegrationMapping")
    .select("entityId")
    .where("entityType", "=", "item")
    .where("externalId", "=", `${company.prefix}-bracket-uuid`)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(mappings).toEqual([{ entityId: itemId }]);
});

// A made part keeps one make method per version; the import links the active one.
test("a part whose child has several make method versions links the active one", async ({
  client,
  company
}) => {
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("makeMethod")
      .values({
        itemId: company.assemblyId,
        version: 2,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    // The screw is the company's assembly, as an earlier import made it.
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "item",
        entityId: company.assemblyId,
        integration: "paperlessPartsId",
        externalId: `${company.prefix}-screw-uuid`,
        companyId: company.companyId
      })
      .execute();
  });

  // The one activeMakeMethods picks: Active first, else the latest version.
  const { id: activeId } = await company.db
    .selectFrom("activeMakeMethods")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  await importBracket(client, company);

  const line = await company.db
    .selectFrom("methodMaterial")
    .select("materialMakeMethodId")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(line).toEqual({ materialMakeMethodId: activeId });
});

test("an order import whose line fails to save fails", async ({
  client,
  company
}) => {
  const salesOrderId = await emptySalesOrder(company);
  const [root] = bracket(company).components!;

  await expect(
    insertOrderLines(client, {
      salesOrderId,
      opportunityId: "",
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER,
      // salesOrderLine.saleQuantity is NUMERIC(16, 5).
      orderItems: [
        {
          lead_days: 7,
          quantity: 1,
          export_controlled: true,
          components: [
            { ...root, id: 1, children: [], deliver_quantity: 1e12 } as never
          ]
        }
      ],
      defaultMethodType: "Pull from Inventory",
      defaultTrackingType: "Inventory"
    })
  ).rejects.toThrow("Failed to insert the sales order line of");
});

test("removing an imported quote or sales order removes its Paperless mapping, so a replay imports it again", async ({
  client,
  company
}) => {
  const quoteId = await emptyQuote(company);
  const salesOrderId = await emptySalesOrder(company);
  await seedBatch(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values([
        {
          entityType: "quote",
          entityId: quoteId,
          integration: "paperlessId",
          externalId: `${company.prefix}-quote-uuid`,
          companyId: company.companyId
        },
        {
          entityType: "salesOrder",
          entityId: salesOrderId,
          integration: "paperlessId",
          externalId: `${company.prefix}-order-uuid`,
          companyId: company.companyId
        }
      ])
      .execute()
  );

  await removeImportedQuote(client, { quoteId, companyId: company.companyId });
  await removeImportedSalesOrder(client, {
    salesOrderId,
    companyId: company.companyId
  });

  const left = async (table: "quote" | "salesOrder", id: string) =>
    (
      await company.db
        .selectFrom(table)
        .select("id")
        .where("id", "=", id)
        .execute()
    ).length;
  const mappings = await company.db
    .selectFrom("externalIntegrationMapping")
    .select("entityType")
    .where("companyId", "=", company.companyId)
    .where("integration", "=", "paperlessId")
    .execute();
  expect({
    quote: await left("quote", quoteId),
    salesOrder: await left("salesOrder", salesOrderId),
    mappings
  }).toEqual({ quote: 0, salesOrder: 0, mappings: [] });
});
