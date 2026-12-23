// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What an operation issues from a kit it consumes: each kit part once, and as
// many as the kit line's quantity of kits needs.

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

/**
 * A one-unit job whose operation consumes `kits` of a kit; a kit holds 3 of a
 * part that a bin of 20 supplies. `linked` also puts the part on the
 * operation itself, as a planner does who links it to the step that uses it.
 */
async function kitJob(
  f: Company,
  { kits, linked }: { kits: number; linked: boolean }
) {
  const key = `${kits}${linked ? "l" : ""}`;
  const item = (name: string) => `${f.prefix}-${key}-${name}`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        ["kit", "part"].map((name) => ({
          id: item(name),
          readableId: item(name).toUpperCase(),
          name,
          type: "Part" as const,
          itemTrackingType: "Inventory" as const,
          replenishmentSystem:
            name === "kit" ? ("Make" as const) : ("Buy" as const),
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: item("bin"),
        name: "Kit bin",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        documentType: "Inventory Receipt",
        itemId: item("part"),
        locationId: f.locationId,
        storageUnitId: item("bin"),
        quantity: 20,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const job = await createJob(f, `kit-${key}`);
  const kitLine = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: (
        await f.db
          .selectFrom("jobOperation")
          .select("jobMakeMethodId")
          .where("id", "=", job.operationId)
          .$narrowType<{ jobMakeMethodId: string }>()
          .executeTakeFirstOrThrow()
      ).jobMakeMethodId,
      jobOperationId: job.operationId,
      itemId: item("kit"),
      itemType: "Part",
      methodType: "Make to Order",
      kit: true,
      description: "Kit",
      quantity: kits,
      estimatedQuantity: kits,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const kitMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("parentMaterialId", "=", kitLine.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const part = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: kitMethod.id,
      jobOperationId: linked ? job.operationId : null,
      itemId: item("part"),
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Part",
      quantity: 3,
      estimatedQuantity: 3 * kits,
      storageUnitId: item("bin"),
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // The job's own part is not what these tests issue.
  await f.db
    .updateTable("jobMaterial")
    .set({ estimatedQuantity: 0 })
    .where("id", "=", job.materialId)
    .where("companyId", "=", f.companyId)
    .execute();
  return { job, partId: part.id, partItem: item("part") };
}

async function completeOne(f: Company, operationId: string) {
  const result = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    { type: "jobOperation", id: operationId, quantity: 1 },
    issueMaterial
  );
  expect(result.error).toBeNull();
}

async function issued(f: Company, partId: string, partItem: string) {
  const [consumed, line] = await Promise.all([
    f.db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum<string>("quantity").as("quantity"))
      .where("itemId", "=", partItem)
      .where("documentType", "=", "Job Consumption")
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow(),
    f.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", partId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ]);
  return {
    consumed: Number(consumed.quantity),
    quantityIssued: Number(line.quantityIssued)
  };
}

test("a kit part also on the kit's operation is issued once", async ({
  company
}) => {
  const { job, partId, partItem } = await kitJob(company, {
    kits: 1,
    linked: true
  });

  await completeOne(company, job.operationId);

  expect(await issued(company, partId, partItem)).toEqual({
    consumed: -3,
    quantityIssued: 3
  });
});

test("a kit line of 2 kits issues twice a kit's part quantity per unit", async ({
  company
}) => {
  const { job, partId, partItem } = await kitJob(company, {
    kits: 2,
    linked: false
  });

  await completeOne(company, job.operationId);

  // 1 unit × 2 kits × 3 parts a kit.
  expect(await issued(company, partId, partItem)).toEqual({
    consumed: -6,
    quantityIssued: 6
  });
});
