// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Completing a rework job returns the units it issued: each comes back to the
// place it left, as the same serial or lot, at its issued cost plus the
// rework cost. A Standard item comes back at standard, and the rest stays in
// WIP for the close.

import type { Company } from "@tests/helpers/company";
import {
  releasedReworkJob as releasedJob,
  reworkLabour as labour,
  reworkStock
} from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;

const complete = (
  ctx: Parameters<typeof production.completeJob>[0],
  jobId: string,
  quantityComplete: number
) => production.completeJob(ctx, { jobId, quantityComplete });

const wipOf = async (f: Company, jobId: string) =>
  Number(
    (
      await f.db
        .selectNoFrom((eb) =>
          eb
            .fn<string>("job_wip_balance", [eb.val(jobId), eb.val(f.companyId)])
            .as("wip")
        )
        .executeTakeFirstOrThrow()
    ).wip
  );

const outputLayers = (f: Company, jobId: string) =>
  f.db
    .selectFrom("costLedger")
    .select(["trackedEntityId", "quantity", "cost"])
    .where("documentId", "=", jobId)
    .where("itemLedgerType", "=", "Output")
    .orderBy("trackedEntityId")
    .execute()
    .then((rows) =>
      rows.map((row) => [
        row.trackedEntityId,
        Number(row.quantity),
        Number(row.cost)
      ])
    );

const statusesOf = (f: Company, ids: string[]) =>
  f.db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "in", ids)
    .orderBy("id")
    .execute()
    .then((rows) => rows.map((row) => row.status));

test("an Average item comes back at its issued cost plus the rework cost, and WIP is 0", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "Average");
  const { jobId } = await releasedJob(as, f, stock, stock.serialItemId, "avg", [
    { trackedEntityId: stock.serial1, quantity: 1 },
    { trackedEntityId: stock.serial2, quantity: 1 }
  ]);
  await labour(f, jobId, 40);

  expect(await complete(as.employee(JOBS), jobId, 2)).toBeOk();

  expect(await statusesOf(f, [stock.serial1, stock.serial2])).toEqual([
    "Available",
    "Available"
  ]);
  expect(await wipOf(f, jobId)).toBe(0);
  const cost = await f.db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("itemId", "=", stock.serialItemId)
    .executeTakeFirstOrThrow();
  expect(Number(cost.unitCost)).toBe(120);
  const units = await f.db
    .selectFrom("jobReworkUnit")
    .select("quantityReceived")
    .where("jobId", "=", jobId)
    .execute();
  expect(units.map((u) => Number(u.quantityReceived))).toEqual([1, 1]);
});

test("a FIFO serial comes back on its own stamped Output layer", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "FIFO");
  const { jobId } = await releasedJob(
    as,
    f,
    stock,
    stock.serialItemId,
    "fifo",
    [
      { trackedEntityId: stock.serial1, quantity: 1 },
      { trackedEntityId: stock.serial2, quantity: 1 }
    ]
  );
  await labour(f, jobId, 40);

  expect(await complete(as.employee(JOBS), jobId, 2)).toBeOk();

  expect(await outputLayers(f, jobId)).toEqual([
    [stock.serial1, 1, 120],
    [stock.serial2, 1, 120]
  ]);
  const receipts = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity", "storageUnitId"])
    .where("documentId", "=", jobId)
    .where("entryType", "=", "Assembly Output")
    .orderBy("trackedEntityId")
    .execute();
  expect(
    receipts.map((r) => [
      r.trackedEntityId,
      Number(r.quantity),
      r.storageUnitId
    ])
  ).toEqual([
    [stock.serial1, 1, stock.bin],
    [stock.serial2, 1, stock.bin]
  ]);
});

test("a Standard item comes back at standard, and the rework cost stays in WIP", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "Standard");
  const { jobId } = await releasedJob(as, f, stock, stock.serialItemId, "std", [
    { trackedEntityId: stock.serial1, quantity: 1 },
    { trackedEntityId: stock.serial2, quantity: 1 }
  ]);
  await labour(f, jobId, 40);

  expect(await complete(as.employee(JOBS), jobId, 2)).toBeOk();

  expect(await outputLayers(f, jobId)).toEqual([
    [stock.serial1, 1, 100],
    [stock.serial2, 1, 100]
  ]);
  expect(await wipOf(f, jobId)).toBe(40);
});

test("a lot comes back as the same lot at the new cost", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "FIFO");
  const { jobId } = await releasedJob(as, f, stock, stock.batchItemId, "lot", [
    { trackedEntityId: stock.lot, quantity: 50 }
  ]);
  await labour(f, jobId, 500);

  expect(await complete(as.employee(JOBS), jobId, 50)).toBeOk();

  expect(await statusesOf(f, [stock.lot])).toEqual(["Available"]);
  const lot = await f.db
    .selectFrom("trackedEntity")
    .select("quantity")
    .where("id", "=", stock.lot)
    .executeTakeFirstOrThrow();
  expect(Number(lot.quantity)).toBe(50);
  // A lot's layer names no lot: it shares the item's layers.
  expect(await outputLayers(f, jobId)).toEqual([[null, 50, 5500]]);
});

test("an untracked quantity comes back to its storage unit", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "FIFO");
  const { jobId } = await releasedJob(
    as,
    f,
    stock,
    stock.untrackedItemId,
    "plain",
    [{ quantity: 10 }]
  );

  expect(await complete(as.employee(JOBS), jobId, 10)).toBeOk();

  const onHand = await f.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<string>("quantity").as("quantity"))
    .where("itemId", "=", stock.untrackedItemId)
    .where("storageUnitId", "=", stock.bin)
    .executeTakeFirstOrThrow();
  expect(Number(onHand.quantity)).toBe(10);
  expect(await outputLayers(f, jobId)).toEqual([[null, 10, 1000]]);
});

test("the serial's history shows the job's Rework and Rework Receipt", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f, "FIFO");
  const { jobId } = await releasedJob(
    as,
    f,
    stock,
    stock.serialItemId,
    "trace",
    [{ trackedEntityId: stock.serial1, quantity: 1 }]
  );
  expect(await complete(as.employee(JOBS), jobId, 1)).toBeOk();

  const asInput = await f.db
    .selectFrom("trackedActivity as a")
    .innerJoin("trackedActivityInput as i", "i.trackedActivityId", "a.id")
    .select("a.type")
    .where("i.trackedEntityId", "=", stock.serial1)
    .where("a.sourceDocumentId", "=", jobId)
    .execute();
  const asOutput = await f.db
    .selectFrom("trackedActivity as a")
    .innerJoin("trackedActivityOutput as o", "o.trackedActivityId", "a.id")
    .select("a.type")
    .where("o.trackedEntityId", "=", stock.serial1)
    .where("a.sourceDocumentId", "=", jobId)
    .execute();
  expect(asInput).toEqual([{ type: "Rework" }]);
  expect(asOutput).toEqual([{ type: "Rework Receipt" }]);
});
