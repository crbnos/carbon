// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A free serial kit that no unit of a released job is waiting for starts a new
// unit on that job and goes into it, in one posting. The job never gets more
// units than its quantity, and the kit cannot start a second unit.

import { type Company, createCompany } from "@tests/helpers/company";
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

test("a free kit starts a unit on a released job with room, and cannot start a second", async ({
  db
}) => {
  const f = await createCompany(db);
  const job = await jobNeedingKit(f, 2);
  const materialId = await materialIdOf(f, job.jobId, job.kitItemId);
  const start = (trackedEntityId: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "trackedEntityToNewUnit",
        jobOperationId: job.operationId,
        materialId,
        trackedEntityId,
        quantity: 1
      },
      issue
    );

  // Two units already exist for a job of quantity two: no room for another.
  const full = await start(job.kitId);
  expect(full.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(2);

  // With room, the kit starts a unit and goes into it.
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

  // Scanning the same kit again does not start a second unit.
  const again = await start(job.kitId);
  expect(again.error).toMatchObject({ status: 400 });
  expect(await unitsOf(f, job.makeMethodId)).toHaveLength(3);
});
