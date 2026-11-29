// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// The job completion's SQL backflush and the app's material draws take the
// same advisory locks, so two draws of one bin never plan from the same stock.

import { untrackedDrawLockKey } from "@carbon/database/picked-consumption";
import { strictBackflushLockKey } from "@carbon/database/strict-backflush";
import { sql } from "kysely";
import {
  type Company,
  createJob,
  seed,
  USER,
  createWorkCenter
} from "./fixtures/company";
import { backendPid, waitUntilBlocked } from "./fixtures/row-lock-race";
import { expect, test } from "./test";

/** A job drawing 2 of the part from `shelf`, which holds 10, in a company on
 *  strict backflush. */
async function strictJob(company: Company) {
  const shelf = `${company.prefix}-shelf`;
  const job = await createJob(company);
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
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        documentType: "Inventory Receipt",
        itemId: company.partId,
        locationId: company.locationId,
        storageUnitId: shelf,
        quantity: 10,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ storageUnitId: shelf })
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .updateTable("companySettings")
      .set({ requireBackflushStorageUnit: true })
      .where("id", "=", company.companyId)
      .execute();
  });
  await createWorkCenter(company);
  return { ...job, shelf };
}

for (const [name, keyOf] of [
  [
    "the untracked draw lock",
    (company: Company) =>
      untrackedDrawLockKey(
        company.companyId,
        company.locationId,
        company.partId
      )
  ],
  [
    "the strict bin lock",
    (company: Company, shelf: string) =>
      strictBackflushLockKey(company.companyId, shelf, company.partId)
  ]
] as const) {
  test(`the SQL backflush waits for ${name}`, async ({
    company,
    connect,
    db
  }) => {
    const draw = await connect();
    const monitor = await connect();
    const job = await strictJob(company);
    const drawPid = await backendPid(draw);
    const backflushPid = await backendPid(db);
    let done = false;
    let backflush: Promise<unknown> | undefined;
    await draw.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyOf(company, job.shelf)}, 0))`.execute(
        trx
      );
      backflush =
        sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`
          .execute(db)
          .finally(() => {
            done = true;
          });
      void backflush.catch(() => {});
      await waitUntilBlocked(monitor, drawPid, backflushPid, () => done);
      expect(done).toBe(false);
    });
    await backflush;

    const { rows } = await sql<{ quantity: number }>`
        SELECT SUM("quantity") AS "quantity" FROM "itemLedger"
        WHERE "companyId" = ${company.companyId} AND "itemId" = ${company.partId}`.execute(
      db
    );
    expect(Number(rows[0]!.quantity)).toBe(8);
  });
}
