// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL) and its PostgREST;
// skipped without one.

// A lock a run holds on one connection while it works on another hung a run
// on a one-connection pool. A fixture's pool has one connection.

import { sql } from "kysely";
import { expect } from "vitest";
import { runMrp } from "@packages/planning/src/mrp/mrp";
import { alwaysPostFixture, USER } from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";

postgrestTest(
  "an MRP run needs one connection and leaves no lock on it",
  async (client) => {
    const f = await alwaysPostFixture();
    try {
      await runMrp(client, f.db, {
        type: "company",
        id: f.companyId,
        companyId: f.companyId,
        userId: USER
      });
      const { rows } = await sql`
        SELECT 1 FROM pg_locks
        WHERE pid = pg_backend_pid() AND locktype = 'advisory'`.execute(f.db);
      expect(rows).toEqual([]);
    } finally {
      await f.cleanup();
    }
  }
);
