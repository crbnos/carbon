// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Each case runs in the test's rolled-back transaction, so it writes nothing.
// The record row is inserted with `session_replication_role = replica` (FKs
// and triggers off). A bare Job row stands behind it: Postgres re-checks the
// FK when a row inserted in the same transaction is updated.

import { insertCompany, newCompany } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { type RawBuilder, sql } from "kysely";
import { describe } from "vitest";

type DbError = { code?: string; message?: string };
type Status = "Reviewed" | "Confirmed" | "Superseded";

/** A company, a bare Job and one record of it in `status`. */
async function seedRecord(trx: Db, status: Status) {
  const company = newCompany();
  const { companyId, prefix } = company;
  const recordId = `${prefix}-rec`;
  const jobId = `${prefix}-job`;
  await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
  await insertCompany(trx, company);
  await sql`SET LOCAL session_replication_role = replica`.execute(trx);
  await sql`INSERT INTO job (id, "jobId", "itemId", "unitOfMeasureCode", "locationId", "companyId", "createdBy")
     VALUES (${jobId}, ${jobId}, 'item-x', 'EA', 'loc-x', ${companyId}, 'system')`.execute(
    trx
  );
  await sql`INSERT INTO "productionRecord" (id, "companyId", "jobId", version, status, snapshot, "snapshotHash", "factsHash", "reviewedBy", "reviewedAt", "createdBy")
     VALUES (${recordId}, ${companyId}, ${jobId}, 1, ${status}, '{"formatVersion":1}', 'h1', 'f1', 'system', NOW(), 'system')`.execute(
    trx
  );
  await sql`SET LOCAL session_replication_role = origin`.execute(trx);
  // The lock steps aside while a sync runs; it is checked on an ordinary write.
  await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(trx);
  return { companyId, recordId, jobId };
}

async function attempt(trx: Db, statement: RawBuilder<unknown>) {
  await sql`SAVEPOINT attempt`.execute(trx);
  try {
    await statement.execute(trx);
    await sql`RELEASE SAVEPOINT attempt`.execute(trx);
    return null;
  } catch (error) {
    await sql`ROLLBACK TO SAVEPOINT attempt`.execute(trx);
    return error as DbError;
  }
}

describe("check_production_record_lock", () => {
  test("refuses a change to a Confirmed record", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Confirmed");
    const error = await attempt(
      db,
      sql`UPDATE "productionRecord" SET snapshot = '{}' WHERE id = ${recordId}`
    );
    expect(error?.message).toContain("cannot be changed");
  });

  test("lets a Confirmed record become Superseded", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Confirmed");
    const error = await attempt(
      db,
      sql`UPDATE "productionRecord" SET status = 'Superseded', "updatedBy" = 'system', "updatedAt" = NOW() WHERE id = ${recordId}`
    );
    expect(error).toBeNull();
  });

  test("refuses a supersede that also changes the snapshot", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Confirmed");
    const error = await attempt(
      db,
      sql`UPDATE "productionRecord" SET status = 'Superseded', snapshot = '{}' WHERE id = ${recordId}`
    );
    expect(error?.message).toContain("cannot be changed");
  });

  test("refuses a change to a Superseded record", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Superseded");
    const error = await attempt(
      db,
      sql`UPDATE "productionRecord" SET "updatedAt" = NOW() WHERE id = ${recordId}`
    );
    expect(error?.message).toContain("cannot be changed");
  });

  test("refuses to delete a Confirmed record", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Confirmed");
    const error = await attempt(
      db,
      sql`DELETE FROM "productionRecord" WHERE id = ${recordId}`
    );
    expect(error?.message).toContain("cannot be deleted");
  });

  test("lets a Reviewed record change and be deleted", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Reviewed");
    const update = await attempt(
      db,
      sql`UPDATE "productionRecord" SET snapshot = '{}' WHERE id = ${recordId}`
    );
    const remove = await attempt(
      db,
      sql`DELETE FROM "productionRecord" WHERE id = ${recordId}`
    );
    expect(update).toBeNull();
    expect(remove).toBeNull();
  });

  test("lets a company delete cascade through a Confirmed record", async ({
    transaction: { db }
  }) => {
    const { companyId } = await seedRecord(db, "Confirmed");
    const error = await attempt(
      db,
      sql`DELETE FROM company WHERE id = ${companyId}`
    );
    expect(error).toBeNull();
  });

  test("steps aside during a demo dataset re-apply", async ({
    transaction: { db }
  }) => {
    const { recordId } = await seedRecord(db, "Confirmed");
    await sql`SET LOCAL "app.dataset_apply" = 'true'`.execute(db);
    const error = await attempt(
      db,
      sql`DELETE FROM "productionRecord" WHERE id = ${recordId}`
    );
    expect(error).toBeNull();
  });

  test("refuses a second Reviewed version of the same Job", async ({
    transaction: { db }
  }) => {
    const { companyId, recordId, jobId } = await seedRecord(db, "Reviewed");
    await sql`SET LOCAL session_replication_role = replica`.execute(db);
    const error = await attempt(
      db,
      sql`INSERT INTO "productionRecord" (id, "companyId", "jobId", version, status, snapshot, "snapshotHash", "factsHash", "correctionReason", "reviewedBy", "reviewedAt", "createdBy")
       VALUES (${`${recordId}-2`}, ${companyId}, ${jobId}, 2, 'Reviewed', '{"formatVersion":1}', 'h2', 'f2', 'x', 'system', NOW(), 'system')`
    );
    expect(error?.code).toBe("23505");
  });
});
