// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A free serial kit resolves to a start at the first operation of a released job with room.

import { resolveTravelerScan } from "@mes/services/traveler.server";
import { jobNeedingKit, materialIdOf } from "@tests/helpers/serial-kit";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("a free kit starts a unit on a released job with room", async ({
  client,
  company
}) => {
  const job = await jobNeedingKit(company, 2);
  // No unit left waiting for the kit, so the job has room.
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

  expect(resolution.kind).toBe("info");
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

test("a job with all its units built starts none until one is scrapped", async ({
  client,
  company
}) => {
  const job = await jobNeedingKit(company, 2);
  await company.db
    .updateTable("trackedEntity")
    .set({ status: "Consumed" })
    .where("companyId", "=", company.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${job.makeMethodId}`)
    .execute();
  const scan = () =>
    resolveTravelerScan(client, {
      companyId: company.companyId,
      locationId: company.locationId,
      employeeId: null,
      trackedEntityId: job.kitId
    });

  expect((await scan()).kind).toBe("info");

  await company.db
    .updateTable("trackedEntity")
    .set({ status: "Scrapped" })
    .where("id", "=", `${company.prefix}-unit-1`)
    .execute();
  expect((await scan()).kind).toBe("start");
});
