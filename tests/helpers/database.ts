// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The local-database gate and connection shared by the live-database
// regressions (payments, memos, charges, reimbursements).
// Loaded for its side effect too: it registers the numeric and date parsers
// the app's client reads with, in node-postgres' process-wide registry.
import { createRequire } from "node:module";
import {
  getPostgresClient,
  type KyselyDatabase
} from "@carbon/database/client";
import {
  CompiledQuery,
  type DatabaseConnection,
  DeleteQueryNode,
  type Driver,
  InsertQueryNode,
  Kysely,
  PostgresAdapter,
  PostgresDriver,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
  type RawBuilder,
  type RootOperationNode,
  sql,
  type Transaction,
  UpdateQueryNode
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
  // The client production builds, so a failed query throws the same
  // DatabaseError.
  return getPostgresClient(openPool(maxConnections), PostgresDriver);
}

/** The worker's connection, as the environment opened it. */
export const workerDatabase = (): Db =>
  getPostgresClient(globalThis.databaseConnection, PostgresDriver);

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

// node-postgres' own text for a parameter's value, which its package exports
// (`pg/lib/*`) and its types do not declare.
const { prepareValue, escapeLiteral } = createRequire(import.meta.url)(
  "pg/lib/utils"
) as {
  prepareValue(value: unknown): unknown;
  escapeLiteral(text: string): string;
};

const literal = (value: unknown): string => {
  const text = prepareValue(value);
  if (text === null || text === undefined) return "NULL";
  return escapeLiteral(
    Buffer.isBuffer(text) ? `\\x${text.toString("hex")}` : String(text)
  );
};

/** `query` with each `$n` outside quotes and comments replaced by its value,
 *  as node-postgres would send it: a statement a simple query can carry with
 *  others. The values keep no type, as a parameter's has none, so Postgres
 *  reads them as it reads parameters. */
function inlined({ sql, parameters }: CompiledQuery): string {
  return sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|--.*|\/\*[\s\S]*?\*\/|(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|\$(\d+)/g,
    (match, _quote, index: string | undefined) =>
      index === undefined ? match : literal(parameters[Number(index) - 1])
  );
}

/** An insert, update or delete without RETURNING: nothing reads its result. */
const returnsNothing = (node: RootOperationNode) =>
  (InsertQueryNode.is(node) ||
    UpdateQueryNode.is(node) ||
    DeleteQueryNode.is(node)) &&
  !node.returning;

/**
 * One transaction on `connection` whose writes that return nothing wait, and
 * go with the next statement that returns rows, or with COMMIT, in one round
 * trip. BEGIN and `setup` go with the first. A failed write is reported there,
 * not where it was called.
 */
class BatchingDriver implements Driver {
  #pending: string[] = [];
  #sent = false;

  constructor(
    private readonly connection: Kysely<KyselyDatabase>,
    private readonly setup: string[]
  ) {}

  // The connection is the caller's: nothing to open, give back or close.
  init = async () => undefined;
  releaseConnection = async () => undefined;
  destroy = async () => undefined;

  async acquireConnection(): Promise<DatabaseConnection> {
    return {
      executeQuery: (query) => this.#execute(query),
      streamQuery: () => {
        throw new Error("a batched transaction does not stream");
      }
    };
  }
  async beginTransaction() {
    this.#pending.push("BEGIN", ...this.setup);
  }
  async commitTransaction() {
    await this.#send("COMMIT");
  }
  async rollbackTransaction() {
    this.#pending = [];
    if (this.#sent) {
      await this.connection.executeQuery(CompiledQuery.raw("ROLLBACK"));
    }
  }

  async #execute<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    if (returnsNothing(query.query)) {
      this.#pending.push(inlined(query));
      return { rows: [] };
    }
    await this.#send();
    return this.connection.executeQuery<R>(query);
  }

  async #send(last?: string) {
    const statements = [...this.#pending.splice(0), ...(last ? [last] : [])];
    if (statements.length === 0) return;
    this.#sent = true;
    await this.connection.executeQuery(
      CompiledQuery.raw(statements.join(";\n"))
    );
  }
}

/**
 * Runs `fn` in a transaction on one of `db`'s connections, after `setup`, in
 * which a write that returns nothing is sent with the next statement that
 * returns rows, or with COMMIT: one round trip for rows that only need
 * writing, where each statement was one. A write has not run when its promise
 * resolves, so nothing may wait on its locks or its error there.
 */
export function batchedTransaction<T>(
  db: Db,
  setup: string[],
  fn: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> {
  return db.connection().execute((connection) =>
    new Kysely<KyselyDatabase>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new BatchingDriver(connection, setup),
        createIntrospector: (kysely) => new PostgresIntrospector(kysely),
        createQueryCompiler: () => new PostgresQueryCompiler()
      }
    })
      .transaction()
      .execute(fn)
  );
}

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
  getPostgresClient(
    {
      // The client is the test's: Kysely gives it back to nobody.
      connect: async () => Object.assign(client, { release() {} }),
      end: async () => undefined
    },
    PostgresDriver
  );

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
