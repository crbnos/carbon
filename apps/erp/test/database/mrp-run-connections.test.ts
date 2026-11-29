// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL) and its PostgREST;
// skipped without one.

// A lock a run holds on one connection while it works on another hung a run
// on a one-connection pool. A fixture's pool has one connection.

import { runMrp } from "@packages/planning/src/mrp/mrp";
import { sql } from "kysely";
import { USER } from "./fixtures/company";
import { expect, test } from "./test";

test("an MRP run needs one connection and leaves no lock on it", async ({
  client,
  company,
  db
}) => {
  await runMrp(client, db, {
    type: "company",
    id: company.companyId,
    companyId: company.companyId,
    userId: USER
  });
  const { rows } = await sql`
        SELECT 1 FROM pg_locks
        WHERE pid = pg_backend_pid() AND locktype = 'advisory'`.execute(db);
  expect(rows).toEqual([]);
});
