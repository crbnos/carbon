// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  type KyselyConfig,
  PostgresAdapter,
  PostgresIntrospector,
  type QueryResult,
  type TransactionSettings
} from "kysely";
import * as pg from "pg";
import type { KyselyDatabase } from "./client.ts";
import { JsonRowsCompiler, jsonRows } from "./json-rows.ts";
import { queryUnder, type Settings } from "./query-under.ts";

/** Who a connection acts as: what row-level security and the triggers read. */
export type DatabaseIdentity = {
  role: "anon" | "authenticated" | "service_role";
  /** The verified token's claims (`auth.uid()` is `sub`). */
  claims?: Record<string, unknown>;
  /** The raw API key, which the policies look up by its hash. */
  apiKey?: string;
};

/** Takes a turn before a connection is asked for; call the result to end it. */
export type TakeTurn = () => Promise<() => void>;

type Pool = Pick<pg.Pool, "connect">;

const CONNECTION_FAILURE = "08006";
const SEARCH_PATH = "public, extensions";

// `ALTER ROLE … SET` values apply when a role signs in, not on SET ROLE.
const STATEMENT_TIMEOUT = {
  anon: "3s",
  authenticated: "8s",
  service_role: "0"
} as const;

/** What PostgREST sets for a request, and the policies and triggers read. */
function settingsOf({ role, claims, apiKey }: DatabaseIdentity): Settings {
  const headers = apiKey === undefined ? {} : { "carbon-key": apiKey };
  return [
    ["role", role],
    ["request.jwt.claims", JSON.stringify({ ...claims, role })],
    ["request.headers", JSON.stringify(headers)],
    ["request.path", ""],
    ["search_path", SEARCH_PATH],
    ["statement_timeout", STATEMENT_TIMEOUT[role]]
  ];
}

/** BEGIN with the settings. SET LOCAL is not a query, so the transaction may
 *  still choose its isolation level after it. */
const beginUnder = (settings: Settings) =>
  [
    "BEGIN",
    ...settings.map(([name, value]) =>
      name === "search_path"
        ? `SET LOCAL search_path = ${value}`
        : `SET LOCAL ${name} = ${pg.escapeLiteral(value)}`
    )
  ].join("; ");

class CallerConnection implements DatabaseConnection {
  readonly client: pg.PoolClient;
  readonly endTurn: () => void;
  private readonly settings: Settings;
  inTransaction = false;

  constructor(client: pg.PoolClient, settings: Settings, endTurn: () => void) {
    this.client = client;
    this.settings = settings;
    this.endTurn = endTurn;
  }

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const values = [...query.parameters];
    const { command, rowCount, rows } = this.inTransaction
      ? await this.client.query(query.sql, values)
      : await queryUnder(this.client, this.settings, query.sql, values);
    const writes = ["INSERT", "UPDATE", "DELETE", "MERGE"].includes(command);
    return {
      numAffectedRows: writes ? BigInt(rowCount ?? 0) : undefined,
      rows: jsonRows(query, rows ?? []) as R[]
    };
  }

  async *streamQuery(): AsyncIterableIterator<never> {
    throw new Error("A caller's connection does not stream");
  }
}

/** Runs each query, and each transaction, as `identity`. */
class CallerDriver implements Driver {
  private readonly pool: Pool;
  private readonly settings: Settings;
  private readonly takeTurn: TakeTurn | undefined;

  constructor(pool: Pool, identity: DatabaseIdentity, takeTurn?: TakeTurn) {
    this.pool = pool;
    this.settings = settingsOf(identity);
    this.takeTurn = takeTurn;
  }

  async init() {}

  async acquireConnection(): Promise<DatabaseConnection> {
    const endTurn = (await this.takeTurn?.()) ?? (() => {});
    try {
      const client = await this.pool.connect();
      return new CallerConnection(client, this.settings, endTurn);
    } catch (error) {
      endTurn();
      throw notConnected(error);
    }
  }

  async beginTransaction(
    connection: CallerConnection,
    { isolationLevel, accessMode }: TransactionSettings
  ) {
    const modes = [
      isolationLevel ? `ISOLATION LEVEL ${isolationLevel}` : "",
      accessMode ?? ""
    ].filter(Boolean);
    // Set first: if this fails, the connection is closed, not reused.
    connection.inTransaction = true;
    await connection.client.query(
      beginUnder(this.settings) +
        (modes.length > 0 ? `; SET TRANSACTION ${modes.join(" ")}` : "")
    );
  }

  async commitTransaction(connection: CallerConnection) {
    await connection.client.query("COMMIT");
    connection.inTransaction = false;
  }

  async rollbackTransaction(connection: CallerConnection) {
    await connection.client.query("ROLLBACK");
    connection.inTransaction = false;
  }

  async savepoint(connection: CallerConnection, name: string) {
    await connection.client.query(`SAVEPOINT ${pg.escapeIdentifier(name)}`);
  }

  async rollbackToSavepoint(connection: CallerConnection, name: string) {
    await connection.client.query(
      `ROLLBACK TO SAVEPOINT ${pg.escapeIdentifier(name)}`
    );
  }

  async releaseSavepoint(connection: CallerConnection, name: string) {
    await connection.client.query(
      `RELEASE SAVEPOINT ${pg.escapeIdentifier(name)}`
    );
  }

  /** One whose transaction did not end is closed: its state is unknown. */
  async releaseConnection(connection: CallerConnection) {
    connection.client.release(connection.inTransaction);
    connection.endTurn();
  }

  async destroy() {}
}

/** pg-pool's own failures (no connection in time) carry no SQLSTATE. */
function notConnected(error: unknown) {
  if (!(error instanceof Error) || "code" in error) return error;
  return Object.assign(error, { code: CONNECTION_FAILURE });
}

/**
 * Kysely acting as `identity` on the process pool: row-level security applies,
 * as it does through PostgREST, and rows have PostgREST's shape.
 */
export function getCallerDatabase(
  pool: Pool,
  identity: DatabaseIdentity,
  options: { log?: KyselyConfig["log"]; takeTurn?: TakeTurn } = {}
): Kysely<KyselyDatabase> {
  return new Kysely<KyselyDatabase>({
    log: options.log,
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new CallerDriver(pool, identity, options.takeTurn),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new JsonRowsCompiler()
    }
  });
}
