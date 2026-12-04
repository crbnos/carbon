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
import { type Client, Pool } from "pg";
import { expect, inject } from "vitest";
import { localDatabaseUrl } from "./database-url";

export type Db = Kysely<KyselyDatabase>;

/** An id, or the prefix of a test's ids, that no other test has. It starts with
 *  the run's name, by which the run's teardown removes what it wrote
 *  (`setup.ts`), so no test or fixture cleans up after itself. */
export const testId = () =>
  `${inject("run")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

/** The running test file, from the database tests' folder. */
function testFile(): string {
  const path = expect.getState().testPath ?? "";
  return path.slice(
    path.indexOf("tests/integration/") + "tests/integration/".length
  );
}

/** Every trigger runs on a fixture's connection, as it does in production.
 * Setup that must skip them says so in its own transaction
 * (`SET LOCAL "app.sync_in_progress"`), never for the session. An edit-lock
 * test needs a second connection because its advisory lock intentionally holds the first.
 * One connection by default: requests in the real seam share it, as they
 * share one transaction's connection in production. */
export async function connectLocalTestDatabase({
  maxConnections = 1
}: { maxConnections?: number } = {}): Promise<Db> {
  return new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({ pool: openPool(maxConnections) })
  });
}

/** The worker's connection, as the environment opened it. */
export const workerDatabase = (): Db =>
  new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({ pool: globalThis.databaseConnection })
  });

function openPool(max: number): Pool {
  const pool = new Pool({
    connectionString: localDatabaseUrl(),
    max,
    application_name: testFile()
  });
  // As the process pool does (`@carbon/database/client`): a client whose
  // session the server ends while in use must fail its test's queries, not
  // the worker.
  pool.on("connect", (client) => {
    client.on("error", () => undefined);
  });
  return pool;
}

/** Opens a connection that closes itself: the test's `connect` fixture. */
export type Connect = typeof connectLocalTestDatabase;

/** Runs `fn` in one transaction with foreign keys and triggers off, for rows
 *  that need nothing behind them. */
export const withoutTriggers = <T>(
  db: Db,
  fn: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> =>
  db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    return fn(trx);
  });

/** A connection of the test's own with foreign keys and triggers off for its
 *  whole life, for rows that need nothing behind them while the code under test
 *  writes to them. */
export async function connectWithoutTriggers(connect: Connect): Promise<Db> {
  const db = await connect();
  await sql`SET session_replication_role = replica`.execute(db);
  return db;
}

/** Kysely over a `pg` client, for what must share its session. */
export const databaseOver = (client: Client): Db =>
  new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({
      pool: {
        // The client is the test's: Kysely gives it back to nobody.
        connect: async () => Object.assign(client, { release() {} }),
        end: async () => undefined
      }
    })
  });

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

/** The source and status of the company's journal `id` names, or undefined
 *  when it names none: what a posting's returned journal id must point at. */
export function journalHeader(
  db: Db,
  companyId: string,
  id: string | null | undefined
) {
  return db
    .selectFrom("journal")
    .select(["sourceType", "status"])
    .where("id", "=", id ?? "")
    .where("companyId", "=", companyId)
    .executeTakeFirst();
}
