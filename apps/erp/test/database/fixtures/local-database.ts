// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The local-database gate and connection shared by the live-database
// regressions (payments, memos, charges, reimbursements).
// Loaded for its side effect too: it registers the numeric and date parsers
// the app's client reads with, in node-postgres' process-wide registry.
import "@carbon/database/client";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  Kysely,
  PostgresDialect,
  type RawBuilder,
  sql,
  type Transaction
} from "kysely";
import { Pool, type PoolClient } from "pg";
import { expect, it } from "vitest";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Is an existing LOCAL database configured?
 *
 *  These regressions exercise real transactions, row locks and concurrency, so
 *  they cannot be faked against a mock. Without a database they SKIP rather than
 *  fail: a failure on a clean checkout just trains people to ignore the suite. */
export const hasLocalDatabase: boolean = (() => {
  const databaseUrl = process.env.SUPABASE_DB_URL;
  if (!databaseUrl) return false;
  try {
    return LOCAL_HOSTS.includes(new URL(databaseUrl).hostname);
  } catch {
    return false;
  }
})();

/** In CI (`CI` is set by the runner) the database exists for one job and is
 *  thrown away with it, so removing a test's rows buys nothing. A company
 *  delete cascades through hundreds of foreign keys and is most of a test's
 *  database time. */
const isDisposableDatabase = Boolean(process.env.CI);

/** Removes a test's rows in one transaction, or does nothing on a disposable
 *  database. It never closes `db`: the caller still destroys it. */
export async function removeTestRows(
  db: Kysely<KyselyDatabase>,
  remove: (trx: Transaction<KyselyDatabase>) => Promise<unknown>
): Promise<void> {
  if (isDisposableDatabase) return;
  await db.transaction().execute(remove);
}

/** Reads until `read` returns something other than undefined, null or false,
 *  and returns it. Vitest's `expect.poll` needs the running test, which
 *  it cannot tell while a file's tests run at the same time. */
export async function waitUntil<T>(
  what: string,
  read: () => Promise<T | undefined | null | false>,
  timeout = 10_000
): Promise<T> {
  const deadline = performance.now() + timeout;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== null && value !== false) return value;
    if (performance.now() > deadline) {
      throw new Error(`Waited ${timeout} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A vitest case for a regression that requires the local database. */
export function databaseTest(
  name: string,
  fn: () => void | Promise<void>
): void {
  it.skipIf(!hasLocalDatabase)(name, fn, 60_000);
}

/** The test worker's connections. A new connection starts cold: Postgres
 *  compiles every trigger, foreign-key cascade and posting function again for
 *  it, and a company delete takes five times as long on one as on a
 *  connection that has deleted a company before. Fixtures lease these. */
let workerConnections: Pool | undefined;

function warmConnections(databaseUrl: string): Pool {
  workerConnections ??= new Pool({
    connectionString: databaseUrl,
    // Locally, trigger suppression on every connection, and the value RESET
    // ALL gives back. CI runs every trigger, as production does.
    options: isDisposableDatabase
      ? undefined
      : "-c app.sync_in_progress=true",
    // No cap of its own: a test holding a lock on one connection while it
    // waits for a second would deadlock with tests waiting on that lock.
    // max_connections is the limit.
    max: Infinity,
    // The next test takes a connection within milliseconds. Idle ones close
    // soon: every worker holding its peak would use up max_connections and
    // shut PostgREST out.
    idleTimeoutMillis: 1_000,
    allowExitOnIdle: true
  });
  return workerConnections;
}

/** The running test file, from the database tests' folder. */
function testFile(): string {
  const path = expect.getState().testPath ?? "";
  return path.slice(path.indexOf("test/database/") + "test/database/".length);
}

/** Puts back what a test may have left on a connection: an open
 *  transaction, temp tables and views, settings and session advisory locks. */
async function resetConnection(client: PoolClient): Promise<void> {
  await client.query("ROLLBACK");
  await client.query(
    "DISCARD TEMP; RESET ALL; SELECT pg_advisory_unlock_all()"
  );
}

/** `size` of the worker's connections, as a pool of that size: a query
 *  waits while all of them are busy. `end` resets them and gives them back;
 *  one that fails its reset is closed. */
function lease(connections: Pool, size: number) {
  // Each leased connection's own release, which gives it back to the worker.
  const leased = new Map<PoolClient, PoolClient["release"]>();
  const free: PoolClient[] = [];
  const waiting: ((client: PoolClient) => void)[] = [];
  let opening = 0;
  const giveBack = (client: PoolClient) => {
    const next = waiting.shift();
    if (next) next(client);
    else free.push(client);
  };
  return {
    async connect(): Promise<PoolClient> {
      const ready = free.pop();
      if (ready) return ready;
      if (leased.size + opening >= size) {
        return new Promise((resolve) => waiting.push(resolve));
      }
      opening += 1;
      const client = await connections.connect().finally(() => {
        opening -= 1;
      });
      leased.set(client, client.release);
      client.release = () => giveBack(client);
      // pg_stat_activity then names the test file holding each connection.
      await client.query("SELECT set_config('application_name', $1, false)", [
        testFile()
      ]);
      return client;
    },
    async end(): Promise<void> {
      await Promise.all(
        [...leased].map(async ([client, returnToWorker]) => {
          try {
            await resetConnection(client);
            returnToWorker();
          } catch (error) {
            returnToWorker(error instanceof Error ? error : true);
          }
        })
      );
      leased.clear();
    }
  };
}

/** Fixture connections have trigger suppression on. An edit-lock test needs a
 * second connection because its advisory lock intentionally holds the first.
 * One connection by default: requests in the real seam share it, as they
 * share one transaction's connection in production. */
export async function connectLocalTestDatabase({
  maxConnections = 1
}: { maxConnections?: number } = {}) {
  const databaseUrl = process.env.SUPABASE_DB_URL;
  if (!databaseUrl || !LOCAL_HOSTS.includes(new URL(databaseUrl).hostname)) {
    throw new Error("These regressions require a local SUPABASE_DB_URL");
  }
  return new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({
      pool: lease(warmConnections(databaseUrl), maxConnections)
    })
  });
}

/**
 * Runs `fn` with `db`'s writes to `table` refused where `refused` holds, so a
 * test can fail an operation part-way through. A temporary view named after
 * the table shadows it on this connection only (pg_temp is searched before
 * public), and its CHECK OPTION refuses the row with SQLSTATE 44000. A trigger
 * would need to own the table, which the test role does not, and its DDL
 * locks the table against every other test running at the same time.
 * `refused` is written into the view, which takes no bind parameters: build
 * its values with `sql.lit`. Rows it matches are also hidden from reads.
 */
export async function withRefusedWrites<T>(
  db: Kysely<KyselyDatabase>,
  table: keyof KyselyDatabase & string,
  refused: RawBuilder<unknown>,
  fn: () => Promise<T>
): Promise<T> {
  await sql`CREATE TEMP VIEW ${sql.id(table)} AS SELECT * FROM public.${sql.id(table)} WHERE (${refused}) IS NOT TRUE WITH CHECK OPTION`.execute(
    db
  );
  try {
    return await fn();
  } finally {
    await sql`DROP VIEW pg_temp.${sql.id(table)}`.execute(db);
  }
}
