// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rework job reworks units already in stock. The database keeps its units to
// the job's own item, fixes them at release, keeps a serial on one open rework
// job, and never lets a job change between making and reworking.

import { createJob, USER } from "@tests/helpers/company";
import { insertReworkJob, reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";

const unit = (
  f: { companyId: string; locationId: string },
  jobId: string,
  itemId: string,
  trackedEntityId: string | null,
  quantity = 1
) => ({
  jobId,
  itemId,
  trackedEntityId,
  locationId: f.locationId,
  quantity,
  companyId: f.companyId,
  createdBy: USER
});

test("a rework job has no seed unit, and a job that makes has one", async ({
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const rework = await insertReworkJob(f, stock.serialItemId, "a", 1);
  const making = await createJob(f, "make");

  const seeds = await db
    .selectFrom("trackedEntity")
    .select((eb) => eb.ref("attributes", "->>").key("Job").as("jobId"))
    .where("companyId", "=", f.companyId)
    .where((eb) =>
      eb(eb.ref("attributes", "->>").key("Job"), "in", [rework, making.jobId])
    )
    .execute();
  expect(seeds).toEqual([{ jobId: making.jobId }]);
});

test("a rework unit is refused on a job that makes", async ({ company: f }) => {
  const stock = await reworkStock(f);
  const making = await createJob(f, "make");

  await expect(
    f.db
      .insertInto("jobReworkUnit")
      .values(unit(f, making.jobId, stock.serialItemId, stock.serial1))
      .execute()
  ).rejects.toThrow("Only a rework job takes rework units");
});

test("a rework unit of another item is refused", async ({ company: f }) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.serialItemId, "a", 1);

  await expect(
    f.db
      .insertInto("jobReworkUnit")
      .values(unit(f, jobId, stock.batchItemId, stock.lot))
      .execute()
  ).rejects.toThrow("A rework unit must be the job's item");
});

test("a rework unit whose serial is of another item is refused", async ({
  company: f
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.serialItemId, "a", 1);

  await expect(
    f.db
      .insertInto("jobReworkUnit")
      .values(unit(f, jobId, stock.serialItemId, stock.lot))
      .execute()
  ).rejects.toThrow("A rework unit's serial or lot must be the job's item");
});

test("the units of a released rework job cannot be added, changed or removed", async ({
  company: f
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.serialItemId, "a", 2);
  const added = await f.db
    .insertInto("jobReworkUnit")
    .values(unit(f, jobId, stock.serialItemId, stock.serial1))
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .updateTable("job")
    .set({ status: "Ready" })
    .where("id", "=", jobId)
    .execute();

  await expect(
    f.db
      .insertInto("jobReworkUnit")
      .values(unit(f, jobId, stock.serialItemId, stock.serial2))
      .execute()
  ).rejects.toThrow(
    "Rework units change only while the job is Draft or Planned"
  );
  await expect(
    f.db
      .updateTable("jobReworkUnit")
      .set({ trackedEntityId: stock.serial2 })
      .where("id", "=", added.id)
      .execute()
  ).rejects.toThrow(
    "Rework units change only while the job is Draft or Planned"
  );
  await expect(
    f.db.deleteFrom("jobReworkUnit").where("id", "=", added.id).execute()
  ).rejects.toThrow(
    "Rework units change only while the job is Draft or Planned"
  );

  // Recording progress on a released unit is not a change of the unit.
  await f.db
    .updateTable("jobReworkUnit")
    .set({ quantityIssued: 1 })
    .where("id", "=", added.id)
    .execute();
});

test("a serial on an open rework job is refused on a second one, and a lot can be split", async ({
  company: f
}) => {
  const stock = await reworkStock(f);
  const first = await insertReworkJob(f, stock.serialItemId, "a", 1);
  const second = await insertReworkJob(f, stock.serialItemId, "b", 1);
  await f.db
    .insertInto("jobReworkUnit")
    .values(unit(f, first, stock.serialItemId, stock.serial1))
    .execute();

  await expect(
    f.db
      .insertInto("jobReworkUnit")
      .values(unit(f, second, stock.serialItemId, stock.serial1))
      .execute()
  ).rejects.toThrow("This serial is already on an open rework job");

  const lotA = await insertReworkJob(f, stock.batchItemId, "la", 20);
  const lotB = await insertReworkJob(f, stock.batchItemId, "lb", 30);
  await f.db
    .insertInto("jobReworkUnit")
    .values([
      unit(f, lotA, stock.batchItemId, stock.lot, 20),
      unit(f, lotB, stock.batchItemId, stock.lot, 30)
    ])
    .execute();
});

test("a job's rework choice cannot change", async ({ company: f }) => {
  const stock = await reworkStock(f);
  const rework = await insertReworkJob(f, stock.serialItemId, "a", 1);
  const making = await createJob(f, "make");

  await expect(
    f.db
      .updateTable("job")
      .set({ reworkFromStock: false })
      .where("id", "=", rework)
      .execute()
  ).rejects.toThrow("A job's rework choice cannot change");
  await expect(
    f.db
      .updateTable("job")
      .set({ reworkFromStock: true })
      .where("id", "=", making.jobId)
      .execute()
  ).rejects.toThrow("A job's rework choice cannot change");
});

test("a job material of the rework job's own item is refused", async ({
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.serialItemId, "a", 1);
  const makeMethod = await db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .executeTakeFirstOrThrow();

  await expect(
    f.db
      .insertInto("jobMaterial")
      .values({
        jobId,
        jobMakeMethodId: makeMethod.id,
        itemId: stock.serialItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Fan",
        quantity: 1,
        estimatedQuantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  ).rejects.toThrow("A job cannot consume the item it produces as a material");
});
