// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The local-database gate and connection shared by the live-database
// regressions (payments, memos, charges, reimbursements).
// Loaded for its side effect too: it registers the numeric and date parsers
// the app's client reads with, in node-postgres' process-wide registry.
import "@carbon/database/client";
import type { KyselyDatabase } from "@carbon/database/client";
import { Kysely, PostgresDialect, type RawBuilder, sql } from "kysely";
import { type Client, Pool, type PoolClient } from "pg";
import { expect, inject } from "vitest";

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

export type Db = Kysely<KyselyDatabase>;

/** An id, or the prefix of a test's ids, that no other test has. It starts with
 *  the run's name, by which the run's teardown removes what it wrote
 *  (`setup.ts`), so no test or fixture cleans up after itself. */
export const testId = () =>
  `${inject("run")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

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

/** `size` of the worker's connections, as a pool of that size: each is taken
 *  by the first query that needs it, and a query waits while all are busy. `end` resets them and gives them back;
 *  one that fails its reset is closed. */
function lease(size: number) {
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
      const connections = warmConnections(localDatabaseUrl());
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
      pool: lease(maxConnections)
    })
  });
}

/** Opens a connection that closes itself: the test's `connect` fixture. */
export type Connect = typeof connectLocalTestDatabase;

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

/** Opens a transaction on a connection of its own, and `rollback` which ends
 *  it. A transaction the code under test opens, on `db` or on `client`, is a
 *  savepoint inside it. */
export async function openTransaction() {
  const connection = lease(1);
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
  await outer.query("BEGIN");
  // Giving the connection back rolls it back.
  return {
    db,
    client: client as Client,
    rollback: () => connection.end()
  };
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
