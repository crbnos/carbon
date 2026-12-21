// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a new revision takes from the revision it was made from, and what it
// starts without.

import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { createRevision } from "~/modules/items/items.server";

/** The fields `createRevision` is given, as the New Revision form reads them. */
async function itemFields(company: Company, itemId: string) {
  return company.db
    .selectFrom("item")
    .select([
      "id",
      "companyId",
      "readableId",
      "name",
      "type",
      "replenishmentSystem",
      "defaultMethodType",
      "itemTrackingType",
      "unitOfMeasureCode",
      "description",
      "sourcingType",
      "thumbnailPath",
      "mpn",
      "modelUploadId",
      "looseKit",
      "operatorPicksScrapReplacement"
    ])
    .where("id", "=", itemId)
    .executeTakeFirstOrThrow();
}

/** Gives the bought part a value of its own in everything a revision copies,
 *  and in the planning fields it does not. */
async function plannedAndPurchasedPart(company: Company) {
  const { companyId, partId, prefix } = company;
  const groupId = `${prefix}-item-group`;
  const supplierPartId = `${prefix}-supplier-part`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "BOX", name: "Box", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("itemPostingGroup")
      .values({ id: groupId, name: "Brackets", companyId, createdBy: USER })
      .execute();
    await trx
      .updateTable("itemReplenishment")
      .set({
        lotSize: 25,
        scrapPercentage: 0.04,
        leadTime: 13,
        preferredSupplierId: company.supplierId,
        purchasingUnitOfMeasureCode: "BOX",
        conversionFactor: 12
      })
      .where("itemId", "=", partId)
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ itemPostingGroupId: groupId })
      .where("itemId", "=", partId)
      .execute();
    await trx.deleteFrom("itemPlanning").where("itemId", "=", partId).execute();
    await trx
      .insertInto("itemPlanning")
      .values({
        itemId: partId,
        locationId: company.locationId,
        reorderingPolicy: "Maximum Quantity",
        demandAccumulationPeriod: 6,
        demandAccumulationSafetyStock: 7,
        reorderPoint: 40,
        reorderQuantity: 50,
        maximumInventoryQuantity: 200,
        minimumOrderQuantity: 10,
        maximumOrderQuantity: 100,
        orderMultiple: 5,
        planningHorizonDays: 90,
        planningTimeFenceDays: 3,
        responsibleEmployee: USER,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplierPart")
      .values({
        id: supplierPartId,
        itemId: partId,
        supplierId: company.supplierId,
        supplierPartId: "ACME-9",
        supplierUnitOfMeasureCode: "BOX",
        minimumOrderQuantity: 2,
        orderMultiple: 4,
        conversionFactor: 12,
        supplierUnitPrice: 30,
        currencyCode: "USD",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplierPartPrice")
      .values([
        {
          supplierPartId,
          quantity: 1,
          supplierUnitPrice: 30,
          leadTime: 5,
          companyId,
          createdBy: USER
        },
        {
          supplierPartId,
          quantity: 10,
          supplierUnitPrice: 24,
          leadTime: 8,
          companyId,
          createdBy: USER
        }
      ])
      .execute();
  });
  return { groupId };
}

const planningOf = (company: Company, itemId: string, locationId: string) =>
  company.db
    .selectFrom("itemPlanning")
    .select([
      "reorderingPolicy",
      "demandAccumulationPeriod",
      "demandAccumulationSafetyStock",
      "reorderPoint",
      "reorderQuantity",
      "maximumInventoryQuantity",
      "minimumOrderQuantity",
      "maximumOrderQuantity",
      "orderMultiple",
      "planningHorizonDays",
      "planningTimeFenceDays",
      "responsibleEmployee"
    ])
    .where("itemId", "=", itemId)
    .where("locationId", "=", locationId)
    .executeTakeFirstOrThrow();

const supplierPartsOf = (company: Company, itemId: string) =>
  company.db
    .selectFrom("supplierPart as part")
    .innerJoin("supplierPartPrice as price", "price.supplierPartId", "part.id")
    .select([
      "part.supplierId",
      "part.supplierPartId",
      "part.supplierUnitOfMeasureCode",
      "part.minimumOrderQuantity",
      "part.orderMultiple",
      "part.conversionFactor",
      "part.supplierUnitPrice",
      "part.currencyCode",
      "price.quantity",
      "price.supplierUnitPrice as breakPrice",
      "price.leadTime"
    ])
    .where("part.itemId", "=", itemId)
    .orderBy("price.quantity")
    .execute();

test("a new revision is bought and stocked as the one it was made from", async ({
  as,
  company,
  db
}) => {
  const { groupId } = await plannedAndPurchasedPart(company);

  const settled = await createRevision(as.system(), {
    item: await itemFields(company, company.partId),
    revision: "B"
  });
  const data = settled.isOk() ? settled.value : null;
  const error = settled.isErr() ? settled.error : null;

  expect(error).toBeNull();
  const revisionId = data!.id;
  expect(
    await db
      .selectFrom("item")
      .select(["readableId", "revision", "name", "active"])
      .where("id", "=", revisionId)
      .executeTakeFirstOrThrow()
  ).toEqual({
    readableId: `${company.prefix}-PART`,
    revision: "B",
    name: "Bracket",
    active: true
  });
  expect(
    await db
      .selectFrom("itemReplenishment")
      .select([
        "lotSize",
        "scrapPercentage",
        "leadTime",
        "preferredSupplierId",
        "purchasingUnitOfMeasureCode",
        "conversionFactor"
      ])
      .where("itemId", "=", revisionId)
      .executeTakeFirstOrThrow()
  ).toEqual({
    lotSize: 25,
    scrapPercentage: 0.04,
    leadTime: 13,
    preferredSupplierId: company.supplierId,
    purchasingUnitOfMeasureCode: "BOX",
    conversionFactor: 12
  });
  expect(
    await db
      .selectFrom("itemCost")
      .select("itemPostingGroupId")
      .where("itemId", "=", revisionId)
      .executeTakeFirstOrThrow()
  ).toEqual({ itemPostingGroupId: groupId });

  const supplierPart = {
    supplierId: company.supplierId,
    supplierPartId: "ACME-9",
    supplierUnitOfMeasureCode: "BOX",
    minimumOrderQuantity: 2,
    orderMultiple: 4,
    conversionFactor: 12,
    supplierUnitPrice: 30,
    currencyCode: "USD"
  };
  const supplierParts = [
    { ...supplierPart, quantity: 1, breakPrice: 30, leadTime: 5 },
    { ...supplierPart, quantity: 10, breakPrice: 24, leadTime: 8 }
  ];
  expect(await supplierPartsOf(company, revisionId)).toEqual(supplierParts);
  expect(await supplierPartsOf(company, company.partId)).toEqual(supplierParts);
});

test("a new revision of a loose kit is a loose kit", async ({
  as,
  company,
  db
}) => {
  await seedBatch(company, (trx) =>
    trx
      .updateTable("item")
      .set({ looseKit: true })
      .where("id", "=", company.partId)
      .execute()
  );

  const revision = await createRevision(as.system(), {
    item: await itemFields(company, company.partId),
    revision: "B"
  });

  expect(revision).toBeOk();
  const data = unwrap(revision);
  expect(
    await db
      .selectFrom("item")
      .select("looseKit")
      .where("id", "=", data.id)
      .executeTakeFirstOrThrow()
  ).toEqual({ looseKit: true });
});

test("a new revision of a part whose operator takes scrap replacements from the shelf keeps that", async ({
  as,
  company,
  db
}) => {
  await seedBatch(company, (trx) =>
    trx
      .updateTable("item")
      .set({ operatorPicksScrapReplacement: true })
      .where("id", "=", company.partId)
      .execute()
  );

  const revision = await createRevision(as.system(), {
    item: await itemFields(company, company.partId),
    revision: "C"
  });

  expect(revision).toBeOk();
  const data = unwrap(revision);
  expect(
    await db
      .selectFrom("item")
      .select("operatorPicksScrapReplacement")
      .where("id", "=", data.id)
      .executeTakeFirstOrThrow()
  ).toEqual({ operatorPicksScrapReplacement: true });
});

test("a new revision takes each location's reorder policy, but not its horizon, fence or planner", async ({
  as,
  company
}) => {
  await plannedAndPurchasedPart(company);

  const settled = await createRevision(as.system(), {
    item: await itemFields(company, company.partId),
    revision: "B"
  });
  const data = settled.isOk() ? settled.value : null;
  const error = settled.isErr() ? settled.error : null;

  expect(error).toBeNull();
  expect(await planningOf(company, data!.id, company.locationId)).toEqual({
    reorderingPolicy: "Maximum Quantity",
    demandAccumulationPeriod: 6,
    demandAccumulationSafetyStock: 7,
    reorderPoint: 40,
    reorderQuantity: 50,
    maximumInventoryQuantity: 200,
    minimumOrderQuantity: 10,
    maximumOrderQuantity: 100,
    orderMultiple: 5,
    planningHorizonDays: null,
    planningTimeFenceDays: null,
    responsibleEmployee: null
  });
  // The source is not planned at the other location.
  expect(await planningOf(company, data!.id, company.otherLocationId)).toEqual({
    reorderingPolicy: "Demand-Based Reorder",
    demandAccumulationPeriod: 4,
    demandAccumulationSafetyStock: 0,
    reorderPoint: 0,
    reorderQuantity: 0,
    maximumInventoryQuantity: 0,
    minimumOrderQuantity: 0,
    maximumOrderQuantity: 0,
    orderMultiple: 1,
    planningHorizonDays: null,
    planningTimeFenceDays: null,
    responsibleEmployee: null
  });
});

test("a revision made inactive stays out of use", async ({
  as,
  company,
  db
}) => {
  const settled = await createRevision(as.system(), {
    item: await itemFields(company, company.partId),
    revision: "B",
    active: false
  });
  const data = settled.isOk() ? settled.value : null;
  const error = settled.isErr() ? settled.error : null;

  expect(error).toBeNull();
  expect(
    await db
      .selectFrom("item")
      .select(["revision", "active"])
      .where("id", "=", data!.id)
      .executeTakeFirstOrThrow()
  ).toEqual({ revision: "B", active: false });
});

/** The assembly's active method: two brackets, put on in one operation. */
async function activeMethod(company: Company) {
  const { companyId, prefix } = company;
  const method = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .executeTakeFirstOrThrow();
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("id", "=", method.id)
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: `${prefix}-process`,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId,
        createdBy: USER
      })
      .execute();
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: method.id,
        processId: `${prefix}-process`,
        description: "Bolt the brackets on",
        laborTime: 0.5,
        companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: method.id,
        methodOperationId: operation.id,
        itemId: company.partId,
        itemType: "Part",
        quantity: 2,
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: USER
      })
      .execute();
  });
}

/** Every version of an item's method, with what it uses and does. */
async function methodsOf(company: Company, itemId: string) {
  const methods = await company.db
    .selectFrom("makeMethod")
    .select(["id", "version", "status"])
    .where("itemId", "=", itemId)
    .orderBy("version")
    .execute();
  return Promise.all(
    methods.map(async ({ id, ...method }) => ({
      ...method,
      materials: await company.db
        .selectFrom("methodMaterial as material")
        .leftJoin(
          "methodOperation as operation",
          "operation.id",
          "material.methodOperationId"
        )
        .select([
          "material.itemId",
          "material.quantity",
          "operation.description as usedAt",
          "operation.makeMethodId as usedIn"
        ])
        .where("material.makeMethodId", "=", id)
        .execute()
        .then((rows) =>
          rows.map(({ usedIn, ...row }) => ({
            ...row,
            usedInThisMethod: usedIn === id
          }))
        ),
      operations: await company.db
        .selectFrom("methodOperation")
        .select(["description", "laborTime"])
        .where("makeMethodId", "=", id)
        .execute()
    }))
  );
}

const bracketMethod = (company: Company) => ({
  materials: [
    {
      itemId: company.partId,
      quantity: 2,
      usedAt: "Bolt the brackets on",
      usedInThisMethod: true
    }
  ],
  operations: [{ description: "Bolt the brackets on", laborTime: 0.5 }]
});

test("a made revision starts with a copy of the method, to change as a Draft", async ({
  as,
  company
}) => {
  await activeMethod(company);

  const settled = await createRevision(as.system(), {
    item: await itemFields(company, company.assemblyId),
    revision: "B"
  });
  const data = settled.isOk() ? settled.value : null;
  const error = settled.isErr() ? settled.error : null;

  expect(error).toBeNull();
  expect(await methodsOf(company, data!.id)).toEqual([
    { version: 1, status: "Draft", ...bracketMethod(company) }
  ]);
  expect(await methodsOf(company, company.assemblyId)).toEqual([
    { version: 1, status: "Active", ...bracketMethod(company) }
  ]);
});

test("a revision whose method could not be copied stands, with an empty method", async ({
  as,
  company,
  db
}) => {
  await activeMethod(company);
  const item = await itemFields(company, company.assemblyId);

  const settled = await withRefusedWrites(
    db,
    "methodMaterial",
    sql`"makeMethodId" NOT IN (SELECT "id" FROM "makeMethod" WHERE "itemId" = ${sql.lit(company.assemblyId)})`,
    () => createRevision(as.system(), { item, revision: "B" })
  );
  const data = settled.isOk() ? settled.value : null;
  const error = settled.isErr() ? settled.error : null;

  expect(error).toBeNull();
  expect(await methodsOf(company, data!.id)).toEqual([
    { version: 1, status: "Draft", materials: [], operations: [] }
  ]);
});
