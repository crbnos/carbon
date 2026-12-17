// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A free serial kit starts a unit on a released job with room, and cannot start a second.

import { type Company, createCompany, createJob } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { jobNeedingKit, materialIdOf } from "@tests/helpers/serial-kit";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** The units of one make method. */
async function unitsOf(f: Company, makeMethodId: string) {
  return f.db
    .selectFrom("trackedEntity")
    .select(["id", "status"])
    .where("companyId", "=", f.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${makeMethodId}`)
    .execute();
}

/** Posts a start at `operationId` that fills `materialId` with the scanned unit. */
function startUnit(
  f: Company,
  args: { operationId: string; materialId: string; trackedEntityId: string }
) {
  return invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "trackedEntityToNewUnit",
      jobOperationId: args.operationId,
      materialId: args.materialId,
      trackedEntityId: args.trackedEntityId
    },
    issue
  );
}

test("a free kit starts a unit on a released job with room, and cannot start a second", async ({
  db
}) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  const materialId = await materialIdOf(f, job.jobId, job.kitItemId);
  const start = (trackedEntityId: string) =>
    startUnit(f, { operationId: job.operationId, materialId, trackedEntityId });

  // Two units already exist for a job of quantity two: no room for another.
  const full = await start(job.kitId);
  expect(full.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(2);

  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", job.jobId)
    .execute();
  const started = await start(job.kitId);
  expect(started.error).toBeNull();
  const newUnitId = started.data?.trackedEntityId as string;
  expect(newUnitId).toEqual(expect.any(String));

  const units = await unitsOf(f, job.makeMethodId);
  expect(units).toHaveLength(3);
  expect(units.find((u) => u.id === newUnitId)?.status).toBe("Reserved");
  const kit = await f.db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", job.kitId)
    .executeTakeFirstOrThrow();
  expect(kit.status).not.toBe("Available");

  const again = await start(job.kitId);
  expect(again.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(3);
});

test("a material of another job cannot start a unit here", async ({ db }) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", job.jobId)
    .execute();
  const other = await createJob(f, "other");
  expect(other.materialId).toEqual(expect.any(String));

  const refused = await startUnit(f, {
    operationId: job.operationId,
    materialId: other.materialId,
    trackedEntityId: job.kitId
  });
  expect(refused.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(2);
});

test("a closed operation cannot start a unit", async ({ db }) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  const materialId = await materialIdOf(f, job.jobId, job.kitItemId);
  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", job.jobId)
    .execute();
  await f.db
    .updateTable("jobOperation")
    .set({ status: "Canceled" })
    .where("id", "=", job.operationId)
    .execute();

  const refused = await startUnit(f, {
    operationId: job.operationId,
    materialId,
    trackedEntityId: job.kitId
  });
  expect(refused.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(2);
});

test("a kit named by its source document starts a unit for a material on no operation", async ({
  db
}) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  const materialId = await materialIdOf(f, job.jobId, job.kitItemId);
  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", job.jobId)
    .execute();
  await f.db
    .updateTable("jobMaterial")
    .set({ jobOperationId: null })
    .where("id", "=", materialId)
    .execute();
  await f.db
    .updateTable("trackedEntity")
    .set({ itemId: null })
    .where("id", "=", job.kitId)
    .execute();

  const started = await startUnit(f, {
    operationId: job.operationId,
    materialId,
    trackedEntityId: job.kitId
  });
  expect(started.error).toBeNull();
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(3);
});

test("a job whose units are not serial starts none", async ({ db }) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  const materialId = await materialIdOf(f, job.jobId, job.kitItemId);
  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", job.jobId)
    .execute();
  await f.db
    .updateTable("jobMakeMethod")
    .set({ requiresSerialTracking: false })
    .where("id", "=", job.makeMethodId)
    .execute();

  const refused = await startUnit(f, {
    operationId: job.operationId,
    materialId,
    trackedEntityId: job.kitId
  });
  expect(refused.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(2);
});
