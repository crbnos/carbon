// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DatabaseConnection, Driver } from "kysely";
import type * as pg from "pg";
import { describe, expect, it } from "vitest";
import { getPostgresClient, localPoolerUrl } from "./client";
import { DatabaseError } from "./database-error";

describe("localPoolerUrl", () => {
  const direct = "postgresql://postgres:postgres@localhost:54322/wt_a";

  it("uses the pooler for the same database", () => {
    const pooler = "postgresql://postgres:postgres@localhost:54329/wt_a";
    expect(localPoolerUrl(direct, pooler)).toBe(pooler);
  });

  it("keeps a SUPABASE_DB_URL that names another database", () => {
    const pooler = "postgresql://postgres:postgres@localhost:54329/wt_b";
    expect(localPoolerUrl(direct, pooler)).toBe(direct);
  });

  it("keeps a SUPABASE_DB_URL on another host with the same database", () => {
    const remote = "postgresql://postgres:x@db.example.com:5432/wt_a";
    const pooler = "postgresql://postgres:postgres@localhost:54329/wt_a";
    expect(localPoolerUrl(remote, pooler)).toBe(remote);
  });

  it("keeps a SUPABASE_DB_URL on another local port or as another user", () => {
    const pooler = "postgresql://postgres:postgres@localhost:54329/wt_a";
    const otherStack = "postgresql://postgres:postgres@localhost:55000/wt_a";
    expect(localPoolerUrl(otherStack, pooler, "54322")).toBe(otherStack);
    expect(localPoolerUrl(direct, pooler, "54322")).toBe(pooler);
    const admin = "postgresql://supabase_admin:postgres@localhost:54322/wt_a";
    expect(localPoolerUrl(admin, pooler, "54322")).toBe(admin);
  });

  it("uses a pooler on another host that was set next to its database", () => {
    const direct = "postgresql://postgres:x@postgres:5432/postgres";
    const pooler = "postgresql://postgres.carbon:x@supavisor:6543/postgres";
    expect(localPoolerUrl(direct, pooler)).toBe(pooler);
  });

  it("treats a blank or missing pooler URL as unset", () => {
    expect(localPoolerUrl(direct, "")).toBe(direct);
    expect(localPoolerUrl(direct, undefined)).toBe(direct);
  });
});

// What node-postgres throws, with the fields it sets for each.
const pgError = (message: string, fields: Record<string, string>) =>
  Object.assign(new Error(message), { severity: "ERROR", ...fields });

const duplicate = pgError(
  'duplicate key value violates unique constraint "item_readableId_key"',
  {
    code: "23505",
    detail: 'Key ("readableId")=(P-1) already exists.',
    constraint: "item_readableId_key",
    table: "item"
  }
);

/** A Kysely client whose every query fails with `failure`: no database. */
function failingClient(failure: unknown) {
  const calls: string[] = [];
  const connection: DatabaseConnection = {
    executeQuery: () => Promise.reject(failure),
    async *streamQuery() {
      yield* [];
      throw failure;
    }
  };
  class FailingDriver implements Driver {
    async init() {}
    async acquireConnection() {
      return connection;
    }
    async beginTransaction() {
      calls.push("begin");
    }
    async commitTransaction() {
      calls.push("commit");
    }
    async rollbackTransaction() {
      calls.push("rollback");
    }
    async releaseConnection() {}
    async destroy() {}
  }
  // The driver never reads the pool.
  const db = getPostgresClient({} as pg.Pool, FailingDriver);
  return { db, calls };
}

async function thrown(query: Promise<unknown>) {
  try {
    await query;
  } catch (error) {
    return error;
  }
  throw new Error("expected the query to fail");
}

describe("a Kysely query that fails", () => {
  it("throws a DatabaseError with the reason a PostgREST query gives", async () => {
    const { db } = failingClient(duplicate);
    const error = await thrown(db.selectFrom("item").selectAll().execute());
    expect(DatabaseError.is(error)).toBe(true);
    expect(error).toMatchObject({
      code: "23505",
      message: 'A record with this "readableId" already exists.',
      reason: { code: "duplicate", values: { columns: '"readableId"' } },
      cause: duplicate
    });
  });

  it("keeps the text a trigger raised", async () => {
    const raised = pgError("Close the period first", { code: "P0001" });
    const { db } = failingClient(raised);
    const error = await thrown(db.selectFrom("item").selectAll().execute());
    expect(error).toMatchObject({
      code: "P0001",
      message: "Close the period first",
      reason: { code: "raw" }
    });
  });

  it("says the database is unavailable when the connection failed", async () => {
    const lost = new Error("Connection terminated unexpectedly");
    const { db } = failingClient(lost);
    const error = await thrown(db.selectFrom("item").selectAll().execute());
    expect(error).toMatchObject({
      code: "",
      kind: "unavailable",
      message:
        "The database is not available right now. Try again in a moment.",
      reason: { code: "unavailable", values: {} },
      cause: lost
    });
  });

  it("fails its transaction with the DatabaseError, which rolls back", async () => {
    const { db, calls } = failingClient(duplicate);
    const error = await thrown(
      db
        .transaction()
        .execute((trx) => trx.selectFrom("item").selectAll().execute())
    );
    expect(error).toMatchObject({ code: "23505", cause: duplicate });
    expect(calls).toEqual(["begin", "rollback"]);
  });
});
