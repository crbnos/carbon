// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A completion that names no location (the MCP completeJob tool leaves it
// optional) receives into the job's own location and storage unit. Before,
// the Job Receipt posted with no location, so no location counted the units.

import { keyCaller } from "@e2e/helpers/callers";
import { type Company, createJob, seed, USER } from "@e2e/helpers/company";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";

/** A job whose own storage unit is a shelf at the job's location. */
async function jobWithShelf(company: Company, key: string) {
  const job = await createJob(company, key);
  const shelf = `${company.prefix}-shelf-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({
        id: shelf,
        name: shelf,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ storageUnitId: shelf })
      .where("id", "=", job.jobId)
      .execute();
  });
  return { ...job, shelf };
}

async function jobReceipts(company: Company, jobId: string) {
  const rows = await company.db
    .selectFrom("itemLedger")
    .select(["locationId", "storageUnitId", "quantity"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", jobId)
    .execute();
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

test("a completion with no location receives into the job's location and storage unit", async ({
  company,
  db
}) => {
  const job = await jobWithShelf(company, "no-location");
  await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${null}, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(await jobReceipts(company, job.jobId)).toEqual([
    { locationId: company.locationId, storageUnitId: job.shelf, quantity: 1 }
  ]);
});

test("a completion with no location refuses a storage unit at another location", async ({
  company,
  db
}) => {
  const job = await createJob(company, "foreign-unit");
  const foreignShelf = `${company.prefix}-shelf-foreign`;
  await seed(company, (trx) =>
    trx
      .insertInto("storageUnit")
      .values({
        id: foreignShelf,
        name: foreignShelf,
        locationId: company.otherLocationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  await expect(
    sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${foreignShelf}, ${null}, ${company.companyId}, ${USER})`.execute(
      db
    )
  ).rejects.toThrow(/is not at the location of job/);
  expect(await jobReceipts(company, job.jobId)).toEqual([]);
});

test("a completion with no location skips the job's own storage unit when it is at another location", async ({
  company,
  db
}) => {
  // The job's default storage unit is stale: it belongs to another location.
  // Refusing would block every completion that names no location, so the
  // receipt lands at the job's location with no storage unit instead.
  const job = await createJob(company, "stale-unit");
  const staleShelf = `${company.prefix}-shelf-stale`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({
        id: staleShelf,
        name: staleShelf,
        locationId: company.otherLocationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ storageUnitId: staleShelf })
      .where("id", "=", job.jobId)
      .execute();
  });
  await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${null}, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(await jobReceipts(company, job.jobId)).toEqual([
    { locationId: company.locationId, storageUnitId: null, quantity: 1 }
  ]);
});

test("a completion to another location keeps it and does not take the job's storage unit", async ({
  company,
  db
}) => {
  const job = await jobWithShelf(company, "other-location");
  await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${company.otherLocationId}, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(await jobReceipts(company, job.jobId)).toEqual([
    { locationId: company.otherLocationId, storageUnitId: null, quantity: 1 }
  ]);
});

test("the ERP receipt accepts an omitted destination and returns the committed job status", async ({
  company: f
}) => {
  const job = await jobWithShelf(f, "default-destination");
  const client = await keyCaller(f, { "production.jobs": "Edit" });
  const receipt = await client.rpc("receive_job_to_inventory", {
    p_job_id: job.jobId,
    p_quantity_complete: 1,
    p_company_id: f.companyId,
    p_user_id: USER
  });
  expect(receipt.error).toBeNull();
  expect(receipt.data).toBe(true);
  expect(await jobReceipts(f, job.jobId)).toEqual([
    { locationId: f.locationId, storageUnitId: job.shelf, quantity: 1 }
  ]);
});
