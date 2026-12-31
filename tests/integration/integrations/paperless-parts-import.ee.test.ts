// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A Paperless Parts import writes a quote's or a sales order's lines, and the
// parts, operations and materials under them, one PostgREST call at a time.
// A write that fails stops the import: the job then removes the document, so
// nothing reports success over a half-imported quote. A part the import made
// whose bill of materials did not save is removed too, so the next import
// makes it again instead of reusing it empty.

import {
  createPartFromComponent,
  finishedImportOf,
  insertOrderLines,
  insertQuoteLines,
  mapImportedDocument,
  markImportFinished,
  removeImportedDocument
} from "@carbon/ee/paperless-parts";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

type Client = Parameters<typeof insertQuoteLines>[0];
type QuoteItem = Parameters<typeof insertQuoteLines>[1]["quoteItems"][number];
type QuoteComponent = NonNullable<QuoteItem["components"]>[number];
/** A component as part creation and order import read it: numeric ids. */
type PartComponent = Parameters<typeof createPartFromComponent>[1]["component"];

/** Larger than NUMERIC(10, 2) holds once the import turns minutes into seconds. */
const OVERFLOWING_MINUTES = 2_000_000;

type BracketOptions = {
  /** Overrides on the bracket itself. */
  root?: Partial<QuoteComponent & PartComponent>;
  /** Screws to a bracket; NaN reaches PostgREST as null. */
  screwQuantity?: number;
};

/** The fields of a made bracket with one cutting operation and a purchased
 *  screw, shared by its quote and part forms. Each skips file downloads
 *  (export controlled). */
function bracketFields(company: Company, { root }: BracketOptions) {
  return {
    root: {
      part_uuid: `${company.prefix}-bracket-uuid`,
      part_number: `${company.prefix}-BRACKET`,
      part_name: "Bracket",
      is_root_component: true,
      export_controlled: true,
      type: "manufactured" as const,
      shop_operations: [
        {
          category: "operation" as const,
          name: `${company.prefix} Cut`,
          setup_time: 30,
          runtime: 2,
          position: 1
        }
      ],
      ...root
    },
    screw: {
      part_uuid: `${company.prefix}-screw-uuid`,
      part_number: `${company.prefix}-SCREW`,
      part_name: "Screw",
      parent_ids: [1],
      export_controlled: true,
      type: "purchased" as const
    }
  };
}

/** The bracket as a quote item, 10 at 12.50 in 10 days. */
function bracket(company: Company, options: BracketOptions = {}): QuoteItem {
  const { root, screw } = bracketFields(company, options);
  return {
    type: "automatic",
    export_controlled: true,
    components: [
      {
        quantities: [{ quantity: 10, unit_price: 12.5, lead_time: 10 }],
        children: [{ child_id: 2, quantity: options.screwQuantity ?? 4 }],
        ...root,
        id: "1"
      },
      { ...screw, id: "2" }
    ]
  };
}

/** The bracket and its screw as part creation reads them. */
function bracketParts(company: Company, options: BracketOptions = {}) {
  const { root, screw } = bracketFields(company, options);
  const screwPart: PartComponent = { ...screw, id: 2 };
  const rootPart: PartComponent = {
    children: [{ child_id: 2, quantity: options.screwQuantity ?? 4 }],
    ...root,
    id: 1
  };
  return { root: rootPart, componentsIndex: new Map([[2, screwPart]]) };
}

/** Creates the bracket part, with the screw, in `company`. */
function importBracket(
  client: Client,
  company: Company,
  options: BracketOptions = {}
) {
  const { root, componentsIndex } = bracketParts(company, options);
  return createPartFromComponent(client, {
    companyId: company.companyId,
    createdBy: USER,
    component: root,
    componentsIndex,
    defaultMethodType: "Pull from Inventory",
    defaultTrackingType: "Inventory"
  });
}

/** A mapping of `entityId` to a Paperless Parts id, as an earlier import
 *  would have written it. */
function seedMapping(
  company: Company,
  mapping: {
    entityType: string;
    entityId: string;
    externalId: string;
    integration?: string;
    metadata?: { import: string };
  }
) {
  return seedBatch(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        integration: "paperlessPartsId",
        ...mapping,
        companyId: company.companyId
      })
      .execute()
  );
}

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

/** The items mapped to the bracket's Paperless Parts id. */
const bracketItemMappings = (company: Company) =>
  company.db
    .selectFrom("externalIntegrationMapping")
    .select("entityId")
    .where("entityType", "=", "item")
    .where("externalId", "=", `${company.prefix}-bracket-uuid`)
    .where("companyId", "=", company.companyId)
    .execute();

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

test.for([
  [
    "operation",
    {
      root: {
        shop_operations: [
          {
            category: "operation",
            name: "Cut",
            setup_time: OVERFLOWING_MINUTES,
            position: 1
          }
        ]
      }
    },
    "Failed to insert quote operation"
  ],
  [
    "price",
    // quoteLinePrice.leadTime is NUMERIC(10, 5).
    { root: { quantities: [{ quantity: 10, unit_price: 1, lead_time: 1e6 }] } },
    "Failed to insert the prices of"
  ],
  [
    "material",
    // quantity is NOT NULL.
    { screwQuantity: Number.NaN },
    "Failed to insert a material of"
  ]
] satisfies [string, BracketOptions, string][])(
  "a quote import whose %s fails to save fails",
  async ([, options, message], { client, company }) => {
    const quoteId = await emptyQuote(company);
    // The bracket is the company's assembly, as an earlier import made it, so
    // only the quote's own writes run.
    await seedMapping(company, {
      entityType: "item",
      entityId: company.assemblyId,
      externalId: `${company.prefix}-bracket-uuid`
    });

    await expect(
      importQuote(client, company, quoteId, [bracket(company, options)])
    ).rejects.toThrow(message);
  }
);

test("a part whose bill of materials fails to save is removed, so the next import makes it again", async ({
  client,
  company
}) => {
  await expect(
    importBracket(client, company, { screwQuantity: Number.NaN })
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
  expect({ items, itemMappings: await bracketItemMappings(company) }).toEqual({
    items: [],
    itemMappings: []
  });

  await expect(importBracket(client, company)).resolves.toEqual({
    itemId: expect.any(String),
    partId: `${company.prefix}-BRACKET`
  });
});

// A part is made inactive, so no item picker offers it half made, and is
// activated once its bill of materials is in.
test("a part the import makes is active once it is finished", async ({
  client,
  company
}) => {
  const { itemId } = await importBracket(client, company);

  const item = await company.db
    .selectFrom("item")
    .select("active")
    .where("id", "=", itemId)
    .executeTakeFirstOrThrow();
  expect(item).toEqual({ active: true });
});

// A part's mapping is keyed by its readableId, which another company can share.
test("importing a part leaves another company's mapping for the same part number alone", async ({
  client,
  company,
  otherCompany
}) => {
  const partNumber = `${company.prefix}-BRACKET`;
  await seedMapping(otherCompany, {
    entityType: "part",
    entityId: partNumber,
    externalId: `${otherCompany.prefix}-bracket-uuid`
  });

  await importBracket(client, company);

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

// Deleting an item in Carbon leaves its mapping: nothing cascades to it.
test("a part whose mapped item was deleted imports again, and its mapping moves to the new item", async ({
  client,
  company
}) => {
  await seedMapping(company, {
    entityType: "item",
    entityId: `${company.prefix}-deleted-item`,
    externalId: `${company.prefix}-bracket-uuid`
  });

  const { itemId } = await importBracket(client, company);

  expect(await bracketItemMappings(company)).toEqual([{ entityId: itemId }]);
});

// A made part keeps one make method per version; the import links the active one.
test("a part whose child has several make method versions links the active one", async ({
  client,
  company
}) => {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("makeMethod")
      .values({
        itemId: company.assemblyId,
        version: 2,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  // The screw is the company's assembly, as an earlier import made it.
  await seedMapping(company, {
    entityType: "item",
    entityId: company.assemblyId,
    externalId: `${company.prefix}-screw-uuid`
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
  const { root } = bracketParts(company);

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
          components: [{ ...root, children: [], deliver_quantity: 1e12 }]
        }
      ],
      defaultMethodType: "Pull from Inventory",
      defaultTrackingType: "Inventory"
    })
  ).rejects.toThrow("Failed to insert the sales order line of");
});

test.for(["quote", "salesOrder"] as const)(
  "removing an imported %s removes its Paperless mapping, so a replay imports it again",
  async (table, { client, company }) => {
    const id =
      table === "quote"
        ? await emptyQuote(company)
        : await emptySalesOrder(company);
    await seedMapping(company, {
      entityType: table,
      entityId: id,
      integration: "paperlessId",
      externalId: `${company.prefix}-${table}-uuid`
    });

    await removeImportedDocument(client, {
      table,
      id,
      companyId: company.companyId
    });

    const documents = await company.db
      .selectFrom(table)
      .select("id")
      .where("id", "=", id)
      .execute();
    const mappings = await company.db
      .selectFrom("externalIntegrationMapping")
      .select("entityId")
      .where("integration", "=", "paperlessId")
      .where("companyId", "=", company.companyId)
      .execute();
    expect({ documents, mappings }).toEqual({ documents: [], mappings: [] });
  }
);

// A replay trusts only a finished import whose document still exists; what an
// unfinished or abandoned import left is removed so it imports again.
test.for([
  ["no mapping", { mapping: null, document: true }, "imports", true],
  [
    "a finished import",
    { mapping: { import: "finished" }, document: true },
    "finds it",
    true
  ],
  [
    "a mapping from before imports were marked",
    { mapping: undefined, document: true },
    "finds it",
    true
  ],
  [
    "an unfinished import",
    { mapping: { import: "started" }, document: true },
    "imports",
    false
  ],
  [
    "a finished import whose quote is gone",
    { mapping: { import: "finished" }, document: false },
    "imports",
    false
  ]
] satisfies [
  string,
  { mapping: { import: string } | null | undefined; document: boolean },
  "imports" | "finds it",
  boolean
][])(
  "a replay of %s %s",
  async ([, given, outcome, quoteKept], { client, company }) => {
    const quoteId = given.document
      ? await emptyQuote(company)
      : `${company.prefix}-gone`;
    if (given.mapping !== null) {
      await seedMapping(company, {
        entityType: "quote",
        entityId: quoteId,
        integration: "paperlessId",
        externalId: `${company.prefix}-quote-uuid`,
        ...(given.mapping ? { metadata: given.mapping } : {})
      });
    }

    const found = await finishedImportOf(client, {
      table: "quote",
      externalId: `${company.prefix}-quote-uuid`,
      companyId: company.companyId
    });

    const mappings = await company.db
      .selectFrom("externalIntegrationMapping")
      .select("entityId")
      .where("integration", "=", "paperlessId")
      .where("companyId", "=", company.companyId)
      .execute();
    const quotes = await company.db
      .selectFrom("quote")
      .select("id")
      .where("id", "=", quoteId)
      .execute();
    const finds = outcome === "finds it";
    expect({ found, mappings, quotes }).toEqual({
      found: finds ? quoteId : null,
      mappings: finds ? [{ entityId: quoteId }] : [],
      quotes: quoteKept ? [{ id: quoteId }] : []
    });
  }
);

test("a document mapped and marked finished is what a replay finds", async ({
  client,
  company
}) => {
  const quoteId = await emptyQuote(company);
  const target = {
    table: "quote" as const,
    id: quoteId,
    companyId: company.companyId
  };

  await mapImportedDocument(client, {
    ...target,
    externalId: `${company.prefix}-quote-uuid`
  });
  await markImportFinished(client, target);

  await expect(
    finishedImportOf(client, {
      table: "quote",
      externalId: `${company.prefix}-quote-uuid`,
      companyId: company.companyId
    })
  ).resolves.toBe(quoteId);
});
