// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { appendFileSync } from "node:fs";
import type pg from "pg";
import { type DbTarget, dbUrl } from "../stack.js";
import { withAdmin } from "./service-schemas.js";

type Client = Pick<pg.Client, "query">;

// Supabase's DDL watch has PostgREST reload its whole schema cache for each new
// table. A new company makes one, and the suite makes a thousand companies: its
// reads then fail while PostgREST reloads.
const RELOAD_TRIGGERS = ["pgrst_ddl_watch", "pgrst_drop_watch"];

// About half the tests' time goes to work for listeners no test has.
// - The realtime broadcast triggers notify browsers.
// - A new company's search table and its SEARCH and EMBEDDING subscriptions feed
//   Inngest's search jobs: each write then queues an event for them through
//   pgmq and pg_net. No trigger writes to the search tables, and no test reads
//   them.
// Every business trigger stays. The nightly run keeps these too
// (`--all-triggers`), so one of them that breaks a write fails there.
const LISTENER_FUNCTIONS = [
  "broadcast_table_changes",
  "broadcast_reference_changes"
];
const SEARCH_INDEX_TRIGGER = "company_search_index_trigger";

/** Turns off what the ERP's database tests do not need. Fails on a name the
 *  schema no longer has, and on a database that holds a company: it is someone's. */
export async function prepareTestDatabase(
  c: Client,
  { allTriggers }: { allTriggers: boolean }
): Promise<string> {
  const one = async <T extends object>(sql: string, values: unknown[] = []) =>
    (await c.query<T>(sql, values)).rows;

  const [state] = await one<{ migrations: string; companies: boolean }>(
    `SELECT (SELECT count(*) FROM supabase_migrations.schema_migrations) AS migrations,
            EXISTS (SELECT 1 FROM public.company) AS companies`
  );
  if (!state || Number(state.migrations) === 0) {
    throw new Error("the database has no migrations applied");
  }
  if (state.companies) {
    throw new Error(
      "the database holds companies: --for-tests turns off live updates and search, so it prepares an empty one only"
    );
  }

  const missing = (kind: string, name: string) =>
    new Error(
      `no ${kind} is named ${name}: update packages/dev/src/services/test-database.ts`
    );
  const events = await one<{ evtname: string }>(
    "SELECT evtname FROM pg_event_trigger WHERE evtname = ANY($1)",
    [RELOAD_TRIGGERS]
  );
  for (const name of RELOAD_TRIGGERS) {
    if (!events.some((event) => event.evtname === name)) {
      throw missing("event trigger", name);
    }
  }
  const statements = RELOAD_TRIGGERS.map(
    (name) => `ALTER EVENT TRIGGER ${name} DISABLE`
  );

  if (!allTriggers) {
    const triggers = await one<{ disable: string; name: string; fn: string }>(
      `SELECT format('ALTER TABLE %s DISABLE TRIGGER %I', tg.tgrelid::regclass, tg.tgname) AS disable,
              tg.tgname AS name, p.proname AS fn
         FROM pg_trigger tg JOIN pg_proc p ON p.oid = tg.tgfoid
        WHERE NOT tg.tgisinternal
          AND (p.proname = ANY($1)
            OR (tg.tgrelid = 'public.company'::regclass AND tg.tgname = $2))`,
      [LISTENER_FUNCTIONS, SEARCH_INDEX_TRIGGER]
    );
    for (const fn of LISTENER_FUNCTIONS) {
      if (!triggers.some((trigger) => trigger.fn === fn)) {
        throw missing("trigger function in use", fn);
      }
    }
    if (!triggers.some((trigger) => trigger.name === SEARCH_INDEX_TRIGGER)) {
      throw missing("trigger on company", SEARCH_INDEX_TRIGGER);
    }
    statements.push(...triggers.map((trigger) => trigger.disable));
  }
  // One simple query is one transaction.
  await c.query(statements.join(";\n"));
  return `${state.migrations} migrations applied; ${statements.length} triggers off`;
}

/** Prepares the database the tests run on, and hands its URL to the job's next
 *  steps. The event triggers belong to supabase_admin. */
export async function testDatabase(
  db: DbTarget,
  opts: { allTriggers: boolean }
): Promise<string> {
  const done = await withAdmin(db, (c) => prepareTestDatabase(c, opts));
  if (process.env.GITHUB_ENV) {
    appendFileSync(process.env.GITHUB_ENV, `SUPABASE_DB_URL=${dbUrl(db)}\n`);
  }
  return done;
}
