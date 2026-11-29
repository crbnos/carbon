// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The local-database gate and connection shared by the live-database
// regressions (payments, memos, charges, reimbursements).
// Loaded for its side effect too: it registers the numeric and date parsers
// the app's client reads with, in node-postgres' process-wide registry.
import "@carbon/database/client";
import type { KyselyDatabase } from "@carbon/database/client";
import type { Catalog } from "@packages/jobs/src/inngest/functions/tasks/company-backup";
import {
  Kysely,
  PostgresDialect,
  type RawBuilder,
  sql,
  type Transaction
} from "kysely";
import { type Client, Pool, type PoolClient } from "pg";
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

/** Removes a test's rows in one transaction, with the interceptors that would
 *  refuse it off, or does nothing on a disposable database. It never closes
 *  `db`: the caller still destroys it. */
export async function removeTestRows(
  db: Kysely<KyselyDatabase>,
  remove: (trx: Transaction<KyselyDatabase>) => Promise<unknown>
): Promise<void> {
  if (isDisposableDatabase) return;
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    await remove(trx);
  });
}

/** The tables the purge walks, read once for the worker. */
let companyTables: Promise<Catalog> | undefined;

/** Removes whole test companies, as the nightly cleanup purges one: every
 *  posted document, guarded or RESTRICT-held row included. A `DELETE FROM
 *  company` is refused by those, and its cascade takes ten times as long. Does
 *  nothing on a disposable database, and never closes `db`. */
export async function removeTestCompanies(
  db: Kysely<KyselyDatabase>,
  companyIds: readonly string[]
): Promise<void> {
  if (isDisposableDatabase) return;
  const [{ dropCompanyTables, purgeCompany }, { getCompanyTableCatalog }] =
    await Promise.all([
      import(
        "@packages/jobs/src/inngest/functions/scheduled/purge-company"
      ),
      import(
        "@packages/jobs/src/inngest/functions/tasks/company-backup"
      )
    ]);
  companyTables ??= getCompanyTableCatalog(db);
  const catalog = await companyTables;
  await db.transaction().execute(async (trx) => {
    for (const companyId of companyIds) {
      await purgeCompany(trx, catalog, companyId, { replica: true });
      await dropCompanyTables(trx, companyId);
    }
  });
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

function localDatabaseUrl(): string {
  const databaseUrl = process.env.SUPABASE_DB_URL;
  if (!databaseUrl || !hasLocalDatabase) {
    throw new Error("These regressions require a local SUPABASE_DB_URL");
  }
  return databaseUrl;
}

/** Every trigger runs on a fixture's connection, as it does in production.
 * Setup that must skip them says so in its own transaction
 * (`SET LOCAL "app.sync_in_progress"`), never for the session. An edit-lock
 * test needs a second connection because its advisory lock intentionally holds the first.
 * One connection by default: requests in the real seam share it, as they
 * share one transaction's connection in production. */
export async function connectLocalTestDatabase({
  maxConnections = 1
}: { maxConnections?: number } = {}) {
  return new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({
      pool: lease(warmConnections(localDatabaseUrl()), maxConnections)
    })
  });
}

/** BEGIN, COMMIT and ROLLBACK as a savepoint of the transaction already open. */
const NESTED_TRANSACTION = {
  begin: "SAVEPOINT nested",
  start: "SAVEPOINT nested",
  commit: "RELEASE SAVEPOINT nested",
  rollback: "ROLLBACK TO SAVEPOINT nested; RELEASE SAVEPOINT nested"
};

function nested(statement: unknown): unknown {
  if (typeof statement !== "string") return statement;
  const transaction = /^\s*(begin|start|commit|rollback)\b(?!\s+to\b)/i.exec(
    statement
  )?.[1];
  return transaction
    ? NESTED_TRANSACTION[
        transaction.toLowerCase() as keyof typeof NESTED_TRANSACTION
      ]
    : statement;
}

/**
 * Runs `fn` in one transaction that is always rolled back, so it writes
 * nothing. A transaction the code under test opens, on `db` or on `client`,
 * is a savepoint inside it. For a test that needs no second connection and
 * whose rows, or DDL on a table of its own, must never reach another test.
 * A lock it takes is held to the end, so it must not write to a row or a
 * table another test uses.
 */
export async function inRolledBackTransaction<T>(
  fn: (transaction: {
    db: Kysely<KyselyDatabase>;
    client: Client;
  }) => Promise<T>
): Promise<T> {
  const connection = lease(warmConnections(localDatabaseUrl()), 1);
  const outer = await connection.connect();
  const client = Object.assign(Object.create(outer), {
    release: () => undefined,
    query: (statement: unknown, ...rest: unknown[]) =>
      Reflect.apply(outer.query, outer, [nested(statement), ...rest])
  });
  const db = new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({
      pool: { connect: async () => client, end: async () => undefined }
    })
  });
  try {
    await outer.query("BEGIN");
    return await fn({ db, client });
  } finally {
    // Giving the connection back rolls it back.
    await connection.end();
  }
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
