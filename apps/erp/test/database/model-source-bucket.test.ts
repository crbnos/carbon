// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The model source lookup: a row only ever reads a file under its own company.
// The lookup reads on the jobs' own connection, so the object is committed.

import { TEMP_STAGING_BUCKET } from "@carbon/files";
import { sql } from "kysely";
import { describe, expect } from "vitest";
import { resolveModelSourceBucket } from "@packages/jobs/src/inngest/functions/tasks/assembler-client";
import {
  connectLocalTestDatabase,
  databaseTest,
  removeTestRows
} from "./fixtures/local-database";

/** Runs `fn` with a file staged under a company's own folder. */
async function withStagedFile(
  fn: (staged: { run: string; owner: string; path: string }) => Promise<void>
) {
  const db = await connectLocalTestDatabase();
  const run = crypto.randomUUID().slice(0, 8);
  const owner = `t-${run}-owner`;
  const path = `${owner}/models/${run}.step`;
  try {
    await sql`INSERT INTO storage.buckets (id, name) VALUES (${TEMP_STAGING_BUCKET}, ${TEMP_STAGING_BUCKET}) ON CONFLICT DO NOTHING`.execute(
      db
    );
    await sql`INSERT INTO storage.objects (bucket_id, name) VALUES (${TEMP_STAGING_BUCKET}, ${path})`.execute(
      db
    );
    await fn({ run, owner, path });
  } finally {
    await removeTestRows(db, async (trx) => {
      await sql`SET LOCAL storage.allow_delete_query = 'true'`.execute(trx);
      await sql`DELETE FROM storage.objects WHERE bucket_id = ${TEMP_STAGING_BUCKET} AND name = ${path}`.execute(
        trx
      );
    });
    await db.destroy();
  }
}

describe("resolveModelSourceBucket", () => {
  databaseTest("finds a staged file for the company that owns it", () =>
    withStagedFile(async ({ owner, path }) => {
      expect(await resolveModelSourceBucket(owner, path)).toBe(
        TEMP_STAGING_BUCKET
      );
    })
  );

  databaseTest("never finds it for a row in another company", () =>
    withStagedFile(async ({ run, path }) => {
      const other = `t-${run}-other`;
      expect(await resolveModelSourceBucket(other, path)).toBeNull();
      expect(
        await resolveModelSourceBucket(other, `${other}/../${path}`)
      ).toBeNull();
    })
  );
});
