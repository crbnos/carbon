// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A kit is issued at op 10, but a part inside it may be used at a step of
// op 30. The operator scraps that part where it is used: at op 30, as many
// as its points of use there take, and not at op 10. A part with no points of
// use is scrappable at every operation, as before.

import { getScrappableParts } from "@carbon/database/scrappable-parts";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

/**
 * A job of 2 kits issued at op 10; a kit holds 4 of part A and 2 of part B.
 * `made` makes the kit on the job; otherwise it is a loose kit pulled from
 * stock. Part A is used 3 a kit at a step of op 30 when `used`.
 */
async function kitJob(
  f: Company,
  key: string,
  { made, used }: { made: boolean; used: boolean }
) {
  const item = (name: string) => `${f.prefix}-pou-${key}-${name}`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        ["kit", "a", "b"].map((name) => ({
          id: item(name),
          readableId: item(name).toUpperCase(),
          name,
          type: "Part" as const,
          itemTrackingType: "Inventory" as const,
          replenishmentSystem:
            name === "kit" ? ("Make" as const) : ("Buy" as const),
          looseKit: name === "kit" && !made,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const job = await createJob(f, `pou-${key}`);
  const { jobMakeMethodId } = await f.db
    .selectFrom("jobOperation")
    .select("jobMakeMethodId")
    .where("id", "=", job.operationId)
    .$narrowType<{ jobMakeMethodId: string }>()
    .executeTakeFirstOrThrow();
  const op30 = await f.db
    .insertInto("jobOperation")
    .values({
      jobId: job.jobId,
      jobMakeMethodId,
      processId: `${f.prefix}-process-pou-${key}`,
      description: "Fit",
      order: 30,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const step = await f.db
    .insertInto("jobOperationStep")
    .values({
      operationId: op30.id,
      name: "Fit part A",
      type: "Checkbox",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const kitLine = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId,
      jobOperationId: job.operationId,
      itemId: item("kit"),
      itemType: "Part",
      methodType: made ? "Make to Order" : "Pull from Inventory",
      kit: made,
      description: "Kit",
      quantity: 2,
      estimatedQuantity: 2,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const parts = [
    { itemId: item("a"), perKit: 4 },
    { itemId: item("b"), perKit: 2 }
  ];
  if (made) {
    const kitMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("parentMaterialId", "=", kitLine.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("jobMaterial")
      .values(
        parts.map((part) => ({
          jobId: job.jobId,
          jobMakeMethodId: kitMethod.id,
          itemId: part.itemId,
          itemType: "Part",
          methodType: "Pull from Inventory" as const,
          description: "Part",
          quantity: part.perKit,
          estimatedQuantity: part.perKit * 2,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  } else {
    const method =
      (await f.db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", item("kit"))
        .executeTakeFirst()) ??
      (await f.db
        .insertInto("makeMethod")
        .values({
          itemId: item("kit"),
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow());
    await f.db
      .insertInto("methodMaterial")
      .values(
        parts.map((part) => ({
          makeMethodId: method.id,
          itemId: part.itemId,
          methodType: "Pull from Inventory" as const,
          quantity: part.perKit,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  }
  if (used) {
    await f.db
      .insertInto("jobMaterialUse")
      .values({
        kitMaterialId: kitLine.id,
        itemId: item("a"),
        jobOperationStepId: step.id,
        quantity: 3,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  }
  return { op10: job.operationId, op30: op30.id, item };
}

/** The kit's parts listed at an operation, with how many: [part, quantity]. */
async function kitPartsAt(
  f: Company,
  operationId: string,
  item: (name: string) => string
) {
  const listed = await getScrappableParts(f.db, {
    companyId: f.companyId,
    jobOperationId: operationId
  });
  const kitItems = new Set([item("a"), item("b")]);
  return (listed?.materials ?? [])
    .flatMap((m) => m.parts)
    .filter((p) => kitItems.has(p.itemId))
    .map((p) => [p.itemId, p.quantity]);
}

test("a loose kit's part is scrappable where it is used, not where the kit is issued", async ({
  company
}) => {
  const { op10, op30, item } = await kitJob(company, "loose", {
    made: false,
    used: true
  });

  // Part A: 3 a kit at op 30 × 2 kits. Part B has no points of use.
  expect(await kitPartsAt(company, op30, item)).toEqual([
    [item("a"), 6],
    [item("b"), 4]
  ]);
  expect(await kitPartsAt(company, op10, item)).toEqual([[item("b"), 4]]);
});

test("a part of a kit made on the job is scrappable where it is used, not where the kit is issued", async ({
  company
}) => {
  const { op10, op30, item } = await kitJob(company, "made", {
    made: true,
    used: true
  });

  expect(await kitPartsAt(company, op30, item)).toEqual([
    [item("a"), 6],
    [item("b"), 4]
  ]);
  expect(await kitPartsAt(company, op10, item)).toEqual([[item("b"), 4]]);
});

test("a kit part with no points of use is scrappable at every operation", async ({
  company
}) => {
  const { op10, op30, item } = await kitJob(company, "unused", {
    made: false,
    used: false
  });

  // 4 a kit × 2 kits, and 2 a kit × 2 kits.
  const everywhere = [
    [item("a"), 8],
    [item("b"), 4]
  ];
  expect(await kitPartsAt(company, op30, item)).toEqual(everywhere);
  expect(await kitPartsAt(company, op10, item)).toEqual(everywhere);
});
