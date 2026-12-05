// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A price break belongs to its supplier part, and goes with it.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectOk } from "@carbon/testing/result";
import { insertCompany, seed, USER } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";

/** A part two suppliers sell, each with a price break. */
async function createSupplierParts(db: Db) {
  const p = testId();
  const companyId = `${p}-company`;
  const item = `${p}-item`;
  const suppliers = [`${p}-supplier-a`, `${p}-supplier-b`] as const;

  const [first, second] = await seed({ db }, async (trx) => {
    await insertCompany(trx, { prefix: p, companyId, groupId: `${p}-group` });
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "EA", name: "Each", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: item,
        readableId: item,
        name: "Bracket",
        type: "Part",
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplier")
      .values(
        suppliers.map((id) => ({
          id,
          readableId: id,
          name: id,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    const parts = await trx
      .insertInto("supplierPart")
      .values(
        suppliers.map((supplierId) => ({
          itemId: item,
          supplierId,
          companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();
    await trx
      .insertInto("supplierPartPrice")
      .values(
        parts.map(({ id }) => ({
          supplierPartId: id,
          quantity: 100,
          supplierUnitPrice: 4,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    return parts.map(({ id }) => id);
  });

  const client = getTestServiceRoleClient();
  return {
    suppliers,
    supplierParts: [first!, second!] as const,
    // The system, so the permission gate passes: what refuses is the operation.
    ctx: createServiceContext({
      actor: { type: "system", onBehalfOf: USER },
      company: { id: companyId, groupId: `${p}-group` },
      caller: client,
      system: () => client,
      pg: () => db,
      kv: () => {
        throw new Error("No operation here reads the cache");
      }
    }),
    /** The supplier parts that are left, and those that have price breaks. */
    left: async () => {
      const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();
      return {
        supplierParts: ids(
          await db
            .selectFrom("supplierPart")
            .select("id")
            .where("companyId", "=", companyId)
            .execute()
        ),
        pricesOf: ids(
          await db
            .selectFrom("supplierPartPrice")
            .select("supplierPartId as id")
            .where("companyId", "=", companyId)
            .execute()
        )
      };
    }
  };
}

test("deleting a supplier part deletes its price breaks and no other's", async ({
  db
}) => {
  const { ctx, supplierParts, left } = await createSupplierParts(db);
  const [deleted, kept] = supplierParts;

  const result = await items.deleteSupplierPart(ctx, { id: deleted });

  expectOk(result);
  expect(await left()).toEqual({ supplierParts: [kept], pricesOf: [kept] });
});

test("deleting a supplier deletes its supplier parts and their price breaks", async ({
  db
}) => {
  const { ctx, suppliers, supplierParts, left } = await createSupplierParts(db);
  const [, kept] = supplierParts;

  const result = await purchasing.deleteSupplier(ctx, {
    supplierId: suppliers[0]
  });

  expectOk(result);
  expect(await left()).toEqual({ supplierParts: [kept], pricesOf: [kept] });
});
