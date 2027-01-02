// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import {
  type AliasedRawBuilder,
  type DatabaseConnection,
  Kysely,
  type KyselyConfig,
  PostgresAdapter,
  type PostgresDialectConfig,
  PostgresDriver,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql,
  type Transaction
} from "kysely";
import type { KyselifyDatabase } from "kysely-supabase";
import * as pg from "pg";
import { toDatabaseError } from "./database-error";
import type { Database as SupabaseDatabase } from "./types";

const logger = getLogger("database");

export type KyselyDatabase = KyselifyDatabase<SupabaseDatabase>;
export type DB = KyselyDatabase;
export type KyselyTx = Transaction<KyselyDatabase>;
export type KyselyDbTx = KyselyDatabase | KyselyTx;

export type { ExpressionBuilder, Kysely } from "kysely";

/** The Postgres type a `values` column is cast to. */
export type ValuesColumnType =
  | "text"
  | "numeric"
  | "integer"
  | "boolean"
  | "date"
  | "timestamptz";

/**
 * A `VALUES` list as a table the query builder can update from, join or
 * insert from: `.updateTable("t").from(values(rows, "v", types))`. Kysely has
 * no builder for it. Each column is cast to `types[column]`, because Postgres
 * reads an uncast parameter in `VALUES` as text. Needs at least one row.
 */
export function values<R extends Record<string, unknown>, A extends string>(
  rows: readonly R[],
  alias: A,
  types: { [K in keyof R]: ValuesColumnType }
): AliasedRawBuilder<R, A> {
  if (rows.length === 0) throw new Error("values() needs at least one row");
  const columns = Object.keys(types) as (keyof R & string)[];
  const list = sql.join(
    rows.map(
      (row) =>
        sql`(${sql.join(
          columns.map(
            (column) => sql`${row[column]}::${sql.raw(types[column])}`
          )
        )})`
    )
  );
  return sql<R>`(VALUES ${list})`.as<A>(
    sql`${sql.ref(alias)}(${sql.join(columns.map((column) => sql.ref(column)))})`
  );
}

/**
 * Runs `fn` in a transaction: the one `db` already is, else a new one. Kysely
 * refuses `transaction()` on a `Transaction`, so a function that may be handed
 * either joins through this rather than opening its own.
 */
export function withTransaction<T>(
  db: Kysely<KyselyDatabase>,
  fn: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> {
  if (db.isTransaction) return fn(db as Transaction<KyselyDatabase>);
  return db.transaction().execute(fn);
}

/** NUMERIC. node-postgres hands it over as text by default, so a scale-5 price
 *  would arrive as a string where the generated types promise a number. */
const NUMERIC_OID = 1700;

/** DATE. node-postgres parses `YYYY-MM-DD` into a JS `Date` at LOCAL midnight
 *  (`postgres-date`: "Force YYYY-MM-DD dates to be parsed as local time"), where
 *  the generated types promise a string — `KyselyDatabase` is
 *  `KyselifyDatabase<SupabaseDatabase>`, so `purchaseInvoice.dateIssued` is
 *  `string | null` to the compiler and a `Date` at runtime.
 *
 *  That gap is invisible to typecheck BY CONSTRUCTION: assigning the `Date` into
 *  something already declared `string` is exactly what the compiler has been told
 *  to expect. It has shipped as a bug at least twice — a `.slice` crash on the
 *  Rillet payment push, and every Ramp draft bill rejected
 *  `422 "Not a valid date"` because a `Date` JSON-serializes as a full timestamp.
 *
 *  Identity, not a reformat: Postgres' wire text for a DATE is `2026-09-15`,
 *  byte-identical to what PostgREST returns, so the Kysely and Supabase clients
 *  agree.
 *
 *  **Deliberately NOT applied to the timestamp OIDs** (1114 / 1184), even though
 *  they carry the same mismatch. Postgres sends `2026-09-15 16:36:52.677+00`
 *  (space-separated, `+00`) where PostgREST sends
 *  `2026-09-15T16:36:52.677+00:00`. An identity parser there would make the two
 *  clients return differently-shaped strings for one column — still `string`, no
 *  longer interchangeable. Fixing those needs a normalizing parser and its own
 *  verification pass.
 *
 *  `date[]` (OID 1182) is unaffected: node-postgres' array parser calls
 *  `postgres-date` directly rather than the registered element parser. There are
 *  no `date[]` columns in the schema today. */
const DATE_OID = 1082;

const identity = (value: string): string => value;

/** node-postgres keeps type parsers in a PROCESS-GLOBAL registry, so these are
 *  registered once at module load rather than as a side effect of constructing a
 *  pool. The namespace and its `default` both carry `types` depending on interop. */
const pgTypes = ((pg as { types?: typeof pg.types }).types ??
  (pg as unknown as { default?: typeof pg }).default?.types)!;
pgTypes.setTypeParser(NUMERIC_OID, Number);
pgTypes.setTypeParser(DATE_OID, identity);

/** Connections in a Node process's one pool. The pools it replaced (10, 5 and
 *  1, one per size asked for) held up to 16 between them. */
const PROCESS_POOL_SIZE = 16;
let processPool: pg.Pool | undefined;

/**
 * The Node process's one connection pool, shared by the app's Kysely client,
 * the jobs and the scripts. Only a script about to exit ends it. A pool per
 * caller let one process hold several, and a caller that ended its pool broke
 * everyone else holding it.
 */
export function getProcessPool(): pg.Pool {
  // An ended pool can never serve again ("Cannot use a pool after calling end
  // on the pool"): a script that ended it and carries on gets a new one.
  if (!processPool || processPool.ending) {
    processPool = createPostgresConnectionPool(PROCESS_POOL_SIZE);
  }
  return processPool;
}

// The pooler URL only when it serves the connection SUPABASE_DB_URL names:
// the same database as the same user (Supavisor's user carries a .<tenant>
// suffix). A pooler on localhost is crbn's (.env.local), which fronts the
// PORT_DB crbn wrote next to it: a caller pointed at a remote server or at
// another local stack must not land on it. A pooler on another host (the
// self-host recipe's supavisor) was set on purpose, next to its own database.
const isLocalHost = (host: string) =>
  host === "localhost" || host === "127.0.0.1" || host === "[::1]";
const dbUser = (u: URL) => decodeURIComponent(u.username).split(".")[0];

export function localPoolerUrl(
  url: string,
  pooler = process.env.SUPABASE_DB_POOLER_URL,
  directPort = process.env.PORT_DB
): string {
  if (!pooler) return url;
  try {
    const p = new URL(pooler);
    const u = new URL(url);
    if (p.pathname !== u.pathname || dbUser(p) !== dbUser(u)) return url;
    if (isLocalHost(p.hostname)) {
      if (!isLocalHost(u.hostname)) return url;
      if (directPort && u.port !== directPort) return url;
    }
    return pooler;
  } catch {
    return url;
  }
}

function createPostgresConnectionPool(connections: number): pg.Pool {
  const url = process.env.SUPABASE_DB_URL!;
  // Hosted: Supavisor's transaction port. Local dev: `crbn`'s PgBouncer, so
  // session-state bugs show up before production.
  const connectionPoolerUrl = url.includes("supabase.co")
    ? url.replace("5432", "6543")
    : localPoolerUrl(url);
  const pool = new pg.Pool({
    connectionString: connectionPoolerUrl,
    max: connections,
    // Fail fast instead of queueing forever when the DB/pooler is unreachable
    // or the pool is saturated.
    connectionTimeoutMillis: 10_000,
    // Rotate connections so direct (non-Supavisor) connections can't rot
    // through NAT/firewall idle limits.
    maxLifetimeSeconds: 1800
  });
  // pg-pool purges the broken client before emitting 'error'; the listener
  // exists because an unlistened EventEmitter 'error' crashes the process.
  pool.on("error", (err) => {
    logger.error("Postgres pool idle client error", { error: err });
  });
  // pg-pool listens only while a client is idle. A client in use whose server
  // ends the session (a send lock's idle_in_transaction_session_timeout, a
  // pooler restart) emits 'error' to no one, which stops the process. The code
  // using it still sees the failure: its queries fail, and the pool discards
  // the client when it is released.
  pool.on("connect", (client) => {
    client.on("error", (err) => {
      logger.warning("Postgres connection lost while in use", { error: err });
    });
  });
  return pool;
}

const MAPPED = Symbol("errors mapped");

// A query's error leaves the connection as a DatabaseError. Kysely gives
// plugins only results, so the connection is where errors can be caught; the
// driver reuses connections, so each is changed once.
function mapErrors(connection: DatabaseConnection): DatabaseConnection {
  const marked = connection as DatabaseConnection & { [MAPPED]?: true };
  if (marked[MAPPED]) return connection;
  const execute = connection.executeQuery.bind(connection);
  const stream = connection.streamQuery.bind(connection);
  marked.executeQuery = async (query) => {
    try {
      return await execute(query);
    } catch (error) {
      throw toDatabaseError(error, { from: "pg" });
    }
  };
  marked.streamQuery = async function* (query, chunkSize) {
    try {
      yield* stream(query, chunkSize);
    } catch (error) {
      throw toDatabaseError(error, { from: "pg" });
    }
  };
  marked[MAPPED] = true;
  return connection;
}

export function getPostgresClient<D = KyselyDatabase>(
  pool: PostgresDialectConfig["pool"],
  log?: KyselyConfig["log"]
): Kysely<D> {
  return new Kysely<D>({
    log,
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => {
        const instance = new PostgresDriver({ pool });
        const acquire = instance.acquireConnection.bind(instance);
        // A failure to connect at all is the database's too.
        instance.acquireConnection = async () => {
          try {
            return mapErrors(await acquire());
          } catch (error) {
            throw toDatabaseError(error, { from: "pg" });
          }
        };
        return instance;
      },
      createIntrospector: (db: Kysely<unknown>) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  });
}
