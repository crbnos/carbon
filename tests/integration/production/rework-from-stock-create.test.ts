// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rework job is made with the units it takes from stock and, when a
// correction is chosen, that correction of its item's method as its routing.
// It never gets the item's make method.

import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { setMethod } from "@tests/helpers/method";
import { reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  createReworkJob,
  setJobReworkUnits
} from "~/modules/production/production.server";
import {
  getMethod,
  type ReworkUnitInput
} from "~/modules/production/production.service";

/** "Strip and rebuild" on the item's active method: one operation with a
 *  step and a part. */
async function stripAndRebuild(f: Company, itemId: string) {
  const makeMethodId = await setMethod(f, itemId, {
    operation: "Assemble",
    uses: [{ itemId: f.partId, quantity: 4 }]
  });
  const correctionId = `${f.prefix}-strip`;
  const child = { companyId: f.companyId, createdBy: USER };
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("methodCorrection")
      .values({
        ...child,
        id: correctionId,
        makeMethodId,
        name: "Strip and rebuild",
        returnTo: "Re-inspect"
      })
      .execute();
    const strip = await trx
      .insertInto("methodOperation")
      .values({
        ...child,
        makeMethodId,
        methodCorrectionId: correctionId,
        processId: `${f.prefix}-Assemble`,
        description: "Strip",
        order: 1
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: strip.id,
        name: "Remove the guard",
        type: "Task"
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        ...child,
        makeMethodId,
        methodCorrectionId: correctionId,
        methodOperationId: strip.id,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA"
      })
      .execute();
  });
  return correctionId;
}

const reworkJob = (
  f: Company,
  itemId: string,
  units: ReworkUnitInput[],
  quantity: number,
  extra: Record<string, unknown> = {}
) => ({
  // The fixture company has no job sequence: name the job.
  jobId: `RW-${Math.random().toString(36).slice(2, 8)}`,
  itemId,
  quantity,
  scrapQuantity: 0,
  unitOfMeasureCode: "EA",
  locationId: f.locationId,
  deadlineType: "No Deadline" as const,
  units,
  ...extra
});

test("a rework job is made with its units and no seed unit", async ({
  as,
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const created = await createReworkJob(
    as.system(),
    reworkJob(
      f,
      stock.serialItemId,
      [
        {
          trackedEntityId: stock.serial1,
          locationId: f.locationId,
          storageUnitId: stock.bin,
          quantity: 1
        },
        {
          trackedEntityId: stock.serial2,
          locationId: f.locationId,
          storageUnitId: stock.bin,
          quantity: 1
        }
      ],
      2
    )
  );
  const { jobId } = created.unwrap()!;

  const job = await db
    .selectFrom("job")
    .select(["reworkFromStock", "itemId"])
    .where("id", "=", jobId)
    .executeTakeFirstOrThrow();
  expect(job).toEqual({ reworkFromStock: true, itemId: stock.serialItemId });
  const units = await db
    .selectFrom("jobReworkUnit")
    .select(["trackedEntityId", "quantity"])
    .where("jobId", "=", jobId)
    .orderBy("trackedEntityId")
    .execute();
  expect(units.map((u) => [u.trackedEntityId, Number(u.quantity)])).toEqual([
    [stock.serial1, 1],
    [stock.serial2, 1]
  ]);
  const seeds = await db
    .selectFrom("trackedEntity")
    .select("id")
    .where(sql<string>`"attributes"->>'Job'`, "=", jobId)
    .execute();
  expect(seeds).toEqual([]);
  // No make method: the item's routing and bill of materials stay off.
  const operations = await db
    .selectFrom("jobOperation")
    .select("id")
    .where("jobId", "=", jobId)
    .execute();
  expect(operations).toEqual([]);
});

test("a rework job made from a correction has the correction's operations, steps and materials", async ({
  as,
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const correctionId = await stripAndRebuild(f, stock.serialItemId);

  const created = await createReworkJob(
    as.system(),
    reworkJob(
      f,
      stock.serialItemId,
      [
        {
          trackedEntityId: stock.serial1,
          locationId: f.locationId,
          quantity: 1
        }
      ],
      1,
      { methodCorrectionId: correctionId }
    )
  );
  const { jobId } = created.unwrap()!;

  const operations = await db
    .selectFrom("jobOperation")
    .select(["id", "description", "status", "reworkId"])
    .where("jobId", "=", jobId)
    .execute();
  expect(
    operations.map((op) => [op.description, op.status, op.reworkId])
  ).toEqual([["Strip", "Ready", null]]);
  const steps = await db
    .selectFrom("jobOperationStep")
    .select("name")
    .where("operationId", "=", operations[0]!.id)
    .execute();
  expect(steps).toEqual([{ name: "Remove the guard" }]);
  const materials = await db
    .selectFrom("jobMaterial")
    .select(["itemId", "jobOperationId", "estimatedQuantity"])
    .where("jobId", "=", jobId)
    .execute();
  expect(
    materials.map((m) => [
      m.itemId,
      m.jobOperationId,
      Number(m.estimatedQuantity)
    ])
  ).toEqual([[f.partId, operations[0]!.id, 2]]);
});

test("a correction of another item's method is refused, and no job is left", async ({
  as,
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const otherCorrection = await stripAndRebuild(f, f.assemblyId);

  const created = await createReworkJob(
    as.system(),
    reworkJob(
      f,
      stock.serialItemId,
      [
        {
          trackedEntityId: stock.serial1,
          locationId: f.locationId,
          quantity: 1
        }
      ],
      1,
      { methodCorrectionId: otherCorrection }
    )
  );
  expect(created).toBeRefused({
    message: "The correction is not on this item's method"
  });
  const jobs = await db
    .selectFrom("job")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("reworkFromStock", "=", true)
    .execute();
  expect(jobs).toEqual([]);
});

test("the units of a released rework job cannot change", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const { jobId } = (
    await createReworkJob(
      as.system(),
      reworkJob(
        f,
        stock.serialItemId,
        [
          {
            trackedEntityId: stock.serial1,
            locationId: f.locationId,
            quantity: 1
          }
        ],
        1
      )
    )
  ).unwrap()!;
  const units: ReworkUnitInput[] = [
    { trackedEntityId: stock.serial2, locationId: f.locationId, quantity: 1 }
  ];
  expect(await setJobReworkUnits(as.system(), { jobId, units })).toBeOk();

  await f.db
    .updateTable("job")
    .set({ status: "Ready" })
    .where("id", "=", jobId)
    .execute();
  expect(await setJobReworkUnits(as.system(), { jobId, units })).toBeRefused({
    message: "Rework units change only while the job is Draft or Planned"
  });
});

test("saving a rework job's units makes its quantity their total", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const { jobId } = (
    await createReworkJob(
      as.system(),
      reworkJob(
        f,
        stock.serialItemId,
        [
          {
            trackedEntityId: stock.serial1,
            locationId: f.locationId,
            quantity: 1
          }
        ],
        1
      )
    )
  ).unwrap()!;
  const units: ReworkUnitInput[] = [
    { trackedEntityId: stock.serial1, locationId: f.locationId, quantity: 1 },
    { trackedEntityId: stock.serial2, locationId: f.locationId, quantity: 1 }
  ];
  expect(await setJobReworkUnits(as.system(), { jobId, units })).toBeOk();

  const job = await f.db
    .selectFrom("job")
    .select("quantity")
    .where("id", "=", jobId)
    .executeTakeFirstOrThrow();
  expect(Number(job.quantity)).toBe(2);
});

test("Get Method on a rework job is refused", async ({ as, company: f }) => {
  const stock = await reworkStock(f);
  await setMethod(f, stock.serialItemId, {
    operation: "Assemble",
    uses: [{ itemId: f.partId, quantity: 1 }]
  });
  const { jobId } = (
    await createReworkJob(
      as.system(),
      reworkJob(
        f,
        stock.serialItemId,
        [
          {
            trackedEntityId: stock.serial1,
            locationId: f.locationId,
            quantity: 1
          }
        ],
        1
      )
    )
  ).unwrap()!;

  await expect(
    getMethod(systemServiceOf(f.ctx, f.groupId), {
      type: "itemToJob",
      sourceId: stock.serialItemId,
      targetId: jobId
    })
  ).rejects.toThrow("A rework job has no make method to get");
});
