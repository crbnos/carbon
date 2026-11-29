// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// The job completion's SQL backflush and the app's material draws take the
// same advisory locks, so two draws of one bin never plan from the same stock.

import { untrackedDrawLockKey } from "@carbon/database/picked-consumption";
import { strictBackflushLockKey } from "@carbon/database/strict-backflush";
import { sql } from "kysely";
import { expect } from "vitest";
import {
  alwaysPostFixture,
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { connectLocalTestDatabase, databaseTest } from "./fixtures/local-database";
import { backendPid, waitUntilBlocked } from "./fixtures/row-lock-race";

/** A job drawing 2 of the part from `shelf`, which holds 10, in a company on
 *  strict backflush. */
async function strictJob(f: Fixture) {
  const shelf = `${f.prefix}-shelf`;
  const job = await jobFixture(f);
  await seed(f, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({
        id: shelf,
        name: shelf,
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
        itemId: f.partId,
        locationId: f.locationId,
        storageUnitId: shelf,
        quantity: 10,
        companyId: f.companyId,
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
      .where("id", "=", f.companyId)
      .execute();
  });
  await workCenterFixture(f);
  return { ...job, shelf };
}

for (const [name, keyOf] of [
  [
    "the untracked draw lock",
    (f: Fixture) => untrackedDrawLockKey(f.companyId, f.locationId, f.partId)
  ],
  [
    "the strict bin lock",
    (f: Fixture, shelf: string) =>
      strictBackflushLockKey(f.companyId, shelf, f.partId)
  ]
] as const) {
  databaseTest(`the SQL backflush waits for ${name}`, async () => {
    const f = await alwaysPostFixture();
    const draw = await connectLocalTestDatabase();
    const monitor = await connectLocalTestDatabase();
    try {
      const job = await strictJob(f);
      const drawPid = await backendPid(draw);
      const backflushPid = await backendPid(f.db);
      let done = false;
      let backflush: Promise<unknown> | undefined;
      await draw.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyOf(f, job.shelf)}, 0))`.execute(
          trx
        );
        backflush =
          sql`SELECT backflush_job_materials(${job.jobId}, 1, ${f.companyId}, ${USER})`
            .execute(f.db)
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
        WHERE "companyId" = ${f.companyId} AND "itemId" = ${f.partId}`.execute(
        f.db
      );
      expect(Number(rows[0]!.quantity)).toBe(8);
    } finally {
      await draw.destroy();
      await monitor.destroy();
      await f.cleanup();
    }
  });
}
