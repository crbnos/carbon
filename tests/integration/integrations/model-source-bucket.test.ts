// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The model source lookup: a row only ever reads a file under its own company.
// The lookup reads on the jobs' own connection, so the object is committed.

import { TEMP_STAGING_BUCKET } from "@carbon/files";
import { resolveModelSourceBucket } from "@packages/jobs/src/inngest/functions/tasks/assembler-client";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

/** Runs `fn` with a file staged under a company's own folder. */
async function withStagedFile(
  db: Db,
  fn: (staged: { run: string; owner: string; path: string }) => Promise<void>
) {
  const run = testId();
  const owner = `${run}-owner`;
  const path = `${owner}/models/${run}.step`;

  await sql`INSERT INTO storage.buckets (id, name) VALUES (${TEMP_STAGING_BUCKET}, ${TEMP_STAGING_BUCKET}) ON CONFLICT DO NOTHING`.execute(
    db
  );
  await sql`INSERT INTO storage.objects (bucket_id, name) VALUES (${TEMP_STAGING_BUCKET}, ${path})`.execute(
    db
  );
  await fn({ run, owner, path });
}

describe("resolveModelSourceBucket", () => {
  test("finds a staged file for the company that owns it", ({ db }) =>
    withStagedFile(db, async ({ owner, path }) => {
      expect(await resolveModelSourceBucket(owner, path)).toBe(
        TEMP_STAGING_BUCKET
      );
    }));

  test("never finds it for a row in another company", ({ db }) =>
    withStagedFile(db, async ({ run, path }) => {
      const other = `${run}-other`;
      expect(await resolveModelSourceBucket(other, path)).toBeNull();
      expect(
        await resolveModelSourceBucket(other, `${other}/../${path}`)
      ).toBeNull();
    }));
});
