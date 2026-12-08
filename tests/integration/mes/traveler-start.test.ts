// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A free serial kit that no unit of a job is waiting for resolves to a start
// at the first operation of a released job with room for a unit. A unit that
// is waiting for the kit still gets it first, and a planned job is never picked.

import { resolveTravelerScan } from "@mes/services/traveler.server";
import { jobNeedingKit, materialIdOf } from "@tests/helpers/serial-kit";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("a free kit starts a unit on a released job with room for one", async ({
  client,
  company
}) => {
  const job = await jobNeedingKit(company, 2);
  // Remove the units so none is waiting for the kit; the job now has room.
  await company.db
    .deleteFrom("trackedEntity")
    .where("companyId", "=", company.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${job.makeMethodId}`)
    .execute();

  const resolution = await resolveTravelerScan(client, {
    companyId: company.companyId,
    locationId: company.locationId,
    employeeId: null,
    trackedEntityId: job.kitId
  });

  const materialId = await materialIdOf(company, job.jobId, job.kitItemId);
  expect(resolution).toMatchObject({
    kind: "start",
    operationId: job.operationId,
    materialId
  });
});

test("a planned job is never started from a kit scan", async ({
  client,
  company
}) => {
  const job = await jobNeedingKit(company, 2);
  await company.db
    .deleteFrom("trackedEntity")
    .where("companyId", "=", company.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${job.makeMethodId}`)
    .execute();
  await company.db
    .updateTable("job")
    .set({ status: "Planned" })
    .where("id", "=", job.jobId)
    .execute();

  const resolution = await resolveTravelerScan(client, {
    companyId: company.companyId,
    locationId: company.locationId,
    employeeId: null,
    trackedEntityId: job.kitId
  });

  expect(resolution.kind).not.toBe("start");
  expect(resolution.kind).not.toBe("claim");
});

test("a unit already waiting for the kit takes it before a new unit starts", async ({
  client,
  company
}) => {
  // Two units of a job of quantity two, neither holding the kit yet.
  const job = await jobNeedingKit(company, 2);

  const resolution = await resolveTravelerScan(client, {
    companyId: company.companyId,
    locationId: company.locationId,
    employeeId: null,
    trackedEntityId: job.kitId
  });

  expect(resolution.kind).toBe("claim");
});
