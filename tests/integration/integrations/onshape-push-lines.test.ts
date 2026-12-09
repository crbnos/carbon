// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// One method's lines from an Onshape push are one commit: the lines, their
// ownership rows and the method's revision move together or not at all, so an
// editor holding the older revision gets a conflict, never a half-written BOM.
import { type Company, seed, USER } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { addPart } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { writeOnshapeMethodLines } from "~/modules/settings/settings.service";

const ONSHAPE_V2 = "onshape-v2";

/**
 * The assembly's method with two lines an earlier push owns (the part, the
 * bracket) and one added by hand (the bolt), and a washer Onshape now adds.
 */
async function pushedMethod(company: Company) {
  const bracketId = await addPart(company, "bracket");
  const boltId = await addPart(company, "bolt");
  const washerId = await addPart(company, "washer");
  const { id: makeMethodId } = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const line = (itemId: string, order: number) => ({
    makeMethodId,
    itemId,
    itemType: "Part" as const,
    quantity: 1,
    methodType: "Pull from Inventory" as const,
    order,
    unitOfMeasureCode: "EA",
    companyId: company.companyId,
    createdBy: USER
  });
  const ids = await seed(company, async (trx) => {
    const [part, bracket, bolt] = await trx
      .insertInto("methodMaterial")
      .values([line(company.partId, 0), line(bracketId, 1), line(boltId, 2)])
      .returning("id")
      .execute();
    const [partMapping, bracketMapping] = await trx
      .insertInto("externalIntegrationMapping")
      .values(
        [part!.id, bracket!.id].map((entityId) => ({
          entityType: "methodMaterial",
          entityId,
          integration: ONSHAPE_V2,
          metadata: JSON.stringify({ makeMethodId }),
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();
    return {
      partLine: part!.id,
      partMapping: partMapping!.id,
      bracketLine: bracket!.id,
      bracketMapping: bracketMapping!.id,
      boltLine: bolt!.id
    };
  });
  const metadata = { makeMethodId, documentId: "document" };
  // The part goes to 3, the bolt is taken over, the washer is added and the
  // bracket, no longer in Onshape, is removed.
  const writes = {
    companyId: company.companyId,
    userId: USER,
    makeMethodId,
    updates: [
      {
        lineId: ids.partLine,
        mappingId: ids.partMapping,
        metadata,
        itemId: company.partId,
        quantity: 3,
        order: 0,
        materialMakeMethodId: null
      }
    ],
    claims: [
      {
        lineId: ids.boltLine,
        update: {
          itemId: boltId,
          quantity: 2,
          order: 1,
          materialMakeMethodId: null
        },
        metadata
      }
    ],
    inserts: [
      {
        row: {
          makeMethodId,
          itemId: washerId,
          itemType: "Part" as const,
          quantity: 4,
          methodType: "Pull from Inventory" as const,
          order: 2,
          unitOfMeasureCode: "EA"
        },
        metadata
      }
    ],
    removeLineIds: [ids.bracketLine],
    removeMappingIds: [ids.bracketMapping]
  };
  return { makeMethodId, ids, writes, bracketId, boltId, washerId };
}

async function linesOf(company: Company, makeMethodId: string) {
  return company.db
    .selectFrom("methodMaterial")
    .select(["itemId", "quantity", "order"])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .orderBy("order")
    .execute();
}

async function ownedItemIds(company: Company, makeMethodId: string) {
  const rows = await company.db
    .selectFrom("externalIntegrationMapping as m")
    .innerJoin("methodMaterial as l", (join) =>
      join
        .onRef("l.id", "=", "m.entityId")
        .onRef("l.companyId", "=", "m.companyId")
    )
    .select("l.itemId")
    .where("m.companyId", "=", company.companyId)
    .where("m.integration", "=", ONSHAPE_V2)
    .where("m.entityType", "=", "methodMaterial")
    .where("l.makeMethodId", "=", makeMethodId)
    .execute();
  return rows.map((row) => row.itemId).sort();
}

async function revisionsOf(company: Company, makeMethodId: string) {
  const method = await company.db
    .selectFrom("makeMethod")
    .select("revision")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const history = await company.db
    .selectFrom("methodRevision")
    .select(["source", "revision", "baseRevision"])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .orderBy("revision")
    .execute();
  return { revision: method.revision, history };
}

test("a push that changes a method's lines records exactly one Sync commit on it", async ({
  company
}) => {
  const { makeMethodId, writes, boltId, washerId } =
    await pushedMethod(company);
  const before = await revisionsOf(company, makeMethodId);

  const result = await writeOnshapeMethodLines(company.db, writes);

  expect(result).toEqual({
    mappingIds: [expect.any(String), expect.any(String)],
    error: null
  });
  expect(await linesOf(company, makeMethodId)).toEqual([
    { itemId: company.partId, quantity: 3, order: 0 },
    { itemId: boltId, quantity: 2, order: 1 },
    { itemId: washerId, quantity: 4, order: 2 }
  ]);
  expect(await ownedItemIds(company, makeMethodId)).toEqual(
    [company.partId, boltId, washerId].sort()
  );
  expect(await revisionsOf(company, makeMethodId)).toEqual({
    revision: before.revision + 1,
    history: [
      ...before.history,
      {
        source: "Sync",
        revision: before.revision + 1,
        baseRevision: before.revision
      }
    ]
  });
});

test("a push that fails part-way writes none of the method's lines and leaves its revision", async ({
  company
}) => {
  const { makeMethodId, ids, writes, bracketId } = await pushedMethod(company);
  const before = await revisionsOf(company, makeMethodId);
  const lines = await linesOf(company, makeMethodId);

  // The bolt's ownership row is the claim's last write, after the update and
  // the removal.
  const result = await withRefusedWrites(
    company.db,
    "externalIntegrationMapping",
    sql`"entityId" = ${sql.lit(ids.boltLine)}`,
    () => writeOnshapeMethodLines(company.db, writes)
  );

  expect(result).toEqual({ mappingIds: null, error: expect.any(String) });
  expect(await linesOf(company, makeMethodId)).toEqual(lines);
  expect(await ownedItemIds(company, makeMethodId)).toEqual(
    [company.partId, bracketId].sort()
  );
  expect(await revisionsOf(company, makeMethodId)).toEqual(before);
});
