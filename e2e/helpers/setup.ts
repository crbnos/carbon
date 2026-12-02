// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Client } from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** What every id of this run's database tests starts with (`testId`). */
    run: string;
  }
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The database the tests run against. This is the one place that asks: a test
 *  never skips itself for want of one. */
function localDatabase(): string {
  const url = process.env.SUPABASE_DB_URL;
  if (!url || !LOCAL_HOSTS.includes(new URL(url).hostname)) {
    throw new Error(
      "The database tests need a local database: set SUPABASE_DB_URL (crbn up writes it to .env.local)"
    );
  }
  return url;
}

/** Vitest's global setup: refuses to run without a database, names the run,
 *  and removes what its database tests wrote when it ends. */
export default function setup(project: TestProject) {
  const url = localDatabase();
  const run = `test${crypto.randomUUID().slice(0, 8)}`;
  project.provide("run", run);
  return async () => {
    // On CI the database is thrown away with the job.
    if (process.env.CI) return;
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await removeRun(client, run);
    } finally {
      await client.end();
    }
  };
}

/**
 * Removes every row of the run's companies, groups and users (a user signed in
 * through Supabase has a uuid: their email starts with the run), and of a run
 * killed over a day ago, in one pass: a second for thousands of companies,
 * where deleting each with its test took a minute and a half. Triggers and
 * foreign keys are off, so no guard refuses it and no order matters.
 */
async function removeRun(client: Client, run: string) {
  const { rows } = await client.query<{ run: string }>(
    `SELECT DISTINCT split_part(id, '-', 1) AS run FROM company
      WHERE id LIKE $1 || '-%'
         OR (id ~ '^test[0-9a-f]{8}-' AND "createdAt" < now() - interval '1 day')`,
    [run]
  );
  for (const { run: one } of rows) {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query("SELECT set_config('test.run', $1 || '-%', true)", [
      one
    ]);
    await client.query(REMOVE_ROWS);
    await client.query("COMMIT");
    await dropCompanyTables(client, one);
  }
}

const REMOVE_ROWS = `
DO $$
DECLARE
  run text := current_setting('test.run');
  people text[] := ARRAY(SELECT id FROM "user" WHERE id LIKE run OR email LIKE run);
  -- A group the app made for a company has an id of its own.
  groups text[] := ARRAY(SELECT "companyGroupId" FROM company WHERE id LIKE run AND "companyGroupId" IS NOT NULL);
  target record;
BEGIN
  -- Rows that name their company only through a parent.
  FOR target IN
    SELECT c.conrelid::regclass AS child, a.attname AS col,
           c.confrelid::regclass AS parent, b.attname AS ref, s.attname AS scope
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = c.confkey[1]
      JOIN pg_attribute s ON s.attrelid = c.confrelid AND NOT s.attisdropped
       AND s.attname IN ('companyId', 'companyGroupId')
     WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
       AND cardinality(c.conkey) = 1
       AND NOT EXISTS (
         SELECT 1 FROM pg_attribute x
          WHERE x.attrelid = c.conrelid AND NOT x.attisdropped
            AND x.attname IN ('companyId', 'companyGroupId'))
  LOOP
    EXECUTE format('DELETE FROM %s c USING %s p WHERE c.%I = p.%I AND (p.%I LIKE $1 OR p.%I = ANY($2))',
      target.child, target.parent, target.col, target.ref, target.scope, target.scope) USING run, groups;
  END LOOP;
  FOR target IN
    SELECT a.attrelid::regclass AS tbl, a.attname AS col
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
       AND a.attname IN ('companyId', 'companyGroupId') AND NOT a.attisdropped
  LOOP
    EXECUTE format('DELETE FROM %s WHERE %I LIKE $1 OR %I = ANY($2)', target.tbl, target.col, target.col) USING run, groups;
  END LOOP;
  DELETE FROM membership WHERE "memberUserId" = ANY(people) OR "groupId" = ANY(people);
  DELETE FROM "userPermission" WHERE id = ANY(people);
  DELETE FROM "userAttributeValue" WHERE "userId" = ANY(people);
  DELETE FROM "group" WHERE id = ANY(people);
  DELETE FROM "user" WHERE id = ANY(people);
  DELETE FROM auth.users WHERE id::text = ANY(people);
  DELETE FROM company WHERE id LIKE run;
  DELETE FROM "companyGroup" WHERE id LIKE run OR id = ANY(groups);
  DELETE FROM period WHERE id LIKE 'test-week-%';
  DELETE FROM storage.objects WHERE name LIKE run OR bucket_id LIKE run;
  DELETE FROM storage.buckets WHERE id LIKE run;
END $$`;

/** Each company's own tables. A few at a time: every drop holds its locks to
 *  the end of its transaction. */
async function dropCompanyTables(client: Client, run: string) {
  const { rows } = await client.query<{ name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
      WHERE schemaname = 'public'
        AND (starts_with(tablename, 'searchIndex_' || $1 || '-')
          OR starts_with(tablename, 'auditLog_' || $1 || '-'))`,
    [run]
  );
  for (let i = 0; i < rows.length; i += 50) {
    const names = rows.slice(i, i + 50).map(({ name }) => name);
    await client.query(`DROP TABLE ${names.join(", ")}`);
  }
}
