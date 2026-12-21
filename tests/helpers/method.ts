// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Items of a company and the methods they are made by.

import type { Database } from "@carbon/database";
import { type Company, seedBatch, USER } from "./company";

type MethodType = Database["public"]["Enums"]["methodType"];

/**
 * A part of the company, id `{prefix}-{key}`, bought unless `make`. `scrap` is
 * its scrap rate (a fraction: 0.1 = 10 %).
 */
export async function addPart(
  f: Company,
  key: string,
  { make = false, scrap = 0 }: { make?: boolean; scrap?: number } = {}
): Promise<string> {
  const id = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: key,
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: make ? "Make" : "Buy",
        defaultMethodType: make ? "Make to Order" : "Pull from Inventory",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemReplenishment")
      .set({ scrapPercentage: scrap })
      .where("itemId", "=", id)
      .execute();
  });
  return id;
}

/** That version of the made item's method, made when it is not there. */
async function versionOf(f: Company, itemId: string, version: number) {
  const existing = await f.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", itemId)
    .where("version", "=", version)
    .executeTakeFirst();
  if (existing) return existing.id;
  const { id } = await f.db
    .insertInto("makeMethod")
    .values({ itemId, version, companyId: f.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

/**
 * Writes the method of a made item: one operation, at a process of its own, and
 * the lines it uses. Version 1 and Active unless told otherwise. A `Make to
 * Order` line takes the newest method of its item, so write that one first.
 */
export async function setMethod(
  f: Company,
  itemId: string,
  {
    uses,
    operation,
    version = 1,
    status = "Active"
  }: {
    uses: { itemId: string; quantity: number; methodType?: MethodType }[];
    operation: string;
    version?: number;
    status?: "Draft" | "Active";
  }
): Promise<string> {
  const { companyId } = f;
  const makeMethodId = await versionOf(f, itemId, version);
  const processId = `${f.prefix}-${operation}`;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status })
      .where("id", "=", makeMethodId)
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: operation,
        defaultStandardFactor: "Hours/Piece",
        companyId,
        createdBy: USER
      })
      .execute();
    const { id: methodOperationId } = await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId,
        processId,
        description: operation,
        laborTime: 0.5,
        companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const subMethods = await trx
      .selectFrom("makeMethod")
      .select(["id", "itemId"])
      .where(
        "itemId",
        "in",
        uses.map((line) => line.itemId)
      )
      .orderBy("version")
      .execute();
    const methodOf = new Map(subMethods.map((row) => [row.itemId, row.id]));
    await trx
      .insertInto("methodMaterial")
      .values(
        uses.map(
          (
            { itemId, quantity, methodType = "Pull from Inventory" },
            index
          ) => ({
            makeMethodId,
            methodOperationId,
            itemId,
            itemType: "Part",
            quantity,
            methodType,
            materialMakeMethodId:
              methodType === "Make to Order" ? methodOf.get(itemId) : null,
            order: index + 1,
            unitOfMeasureCode: "EA",
            companyId,
            createdBy: USER
          })
        )
      )
      .execute();
  });
  return makeMethodId;
}

/** What a job is to be made by: every method of it, the job's own first, with
 *  its lines and operations. */
export async function jobMethodsOf(f: Company, jobId: string) {
  const methods = await f.db
    .selectFrom("jobMakeMethod")
    .select(["id", "itemId", "version", "parentMaterialId"])
    .where("jobId", "=", jobId)
    .orderBy((eb) => eb("parentMaterialId", "is not", null))
    .orderBy("itemId")
    .execute();
  return Promise.all(
    methods.map(async ({ id, parentMaterialId, ...method }) => ({
      ...method,
      madeFor: parentMaterialId
        ? (
            await f.db
              .selectFrom("jobMaterial")
              .select("itemId")
              .where("id", "=", parentMaterialId)
              .executeTakeFirstOrThrow()
          ).itemId
        : null,
      materials: await f.db
        .selectFrom("jobMaterial as material")
        .leftJoin(
          "jobOperation as operation",
          "operation.id",
          "material.jobOperationId"
        )
        .select([
          "material.itemId",
          "material.methodType",
          "material.quantity",
          "material.estimatedQuantity",
          "material.scrapQuantity",
          "operation.description as usedAt"
        ])
        .where("material.jobMakeMethodId", "=", id)
        .orderBy("material.order")
        .execute(),
      operations: await f.db
        .selectFrom("jobOperation")
        .select([
          "description",
          "laborTime",
          "targetQuantity",
          "operationQuantity"
        ])
        .where("jobMakeMethodId", "=", id)
        .orderBy("order")
        .execute()
    }))
  );
}
