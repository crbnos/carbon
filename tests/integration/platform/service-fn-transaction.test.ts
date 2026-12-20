// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import {
  type Actor,
  createServiceContext,
  defineServiceFn
} from "@carbon/api/service-fn.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { ConflictRefusal, RuleRefusal } from "@carbon/database/refusal";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { z } from "zod";

let db: Kysely<KyselyDatabase>;

const unavailable = () => {
  throw new Error("not used by this test");
};

const origin = { ip: "203.0.113.9", city: "Oslo", userAgent: "agent/1.0" };

const contextOn = (
  pg: Kysely<KyselyDatabase>,
  actor: Actor = { type: "system", onBehalfOf: "system" }
) =>
  createServiceContext({
    actor,
    company: { id: "c1", groupId: "g1" },
    origin,
    caller: unavailable as never,
    system: unavailable,
    pg: () => pg,
    kv: unavailable
  });

// A composed operation that writes, then refuses.
const writeThenRefuse = defineServiceFn({
  input: z.object({ id: z.string(), refuse: z.boolean() }),
  permission: "employee",
  async run(ctx, { id, refuse }) {
    await sql`INSERT INTO service_fn_tx_probe (id) VALUES (${id})`.execute(
      ctx.asSystem.pg
    );
    return refuse
      ? new RuleRefusal({ message: "Refused after writing" })
      : { id };
  }
});

// Writes in a transaction, then finds the caller lacks a page the data decides.
const writeThenRequire = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: "employee",
  async run(ctx, { id }) {
    const settled = await ctx.transaction(async (tx) => {
      await sql`INSERT INTO service_fn_tx_probe (id) VALUES (${id})`.execute(
        tx.asSystem.pg
      );
      const lacking = tx.lacks({ "accounting.journalEntries": "Edit" });
      if (lacking) return lacking;
      return { id };
    });
    if (settled.isErr()) return settled.error;
    return settled.value;
  }
});

/** An employee who views journal entries and edits nothing. */
const journalViewer: Actor = {
  type: "user",
  role: "employee",
  userId: "u1",
  permissions: {
    "accounting.journalEntries": {
      view: ["c1"],
      create: [],
      update: [],
      delete: []
    }
  }
};

const written = async (id: string) =>
  (
    await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM service_fn_tx_probe WHERE id = ${id}`.execute(
      db
    )
  ).rows[0]?.n;

describe("ctx.transaction with a composed service function", () => {
  test.beforeAll(async ({ db: connection }) => {
    db = connection;
    // One connection (the fixture's pool holds one), so the temp table is
    // the transaction's own.
    await sql`CREATE TEMP TABLE service_fn_tx_probe (id text)`.execute(db);
  });
  test.afterAll(async () => {
    await sql`DROP TABLE service_fn_tx_probe`.execute(db);
  });

  test("rolls back what it wrote when it refuses", async () => {
    const id = crypto.randomUUID();
    const result = await contextOn(db).transaction((tx) =>
      writeThenRefuse(tx, { id, refuse: true })
    );
    expect(result).toBeRefused({
      category: "rule",
      message: "Refused after writing"
    });
    expect(await written(id)).toBe(0);
  });

  test("commits what it wrote when it succeeds", async () => {
    const id = crypto.randomUUID();
    const result = await contextOn(db).transaction((tx) =>
      writeThenRefuse(tx, { id, refuse: false })
    );
    expect(result).toBeOk();
    expect(await written(id)).toBe(1);
  });

  test("rolls back the outer transaction a joined refusal is returned from", async () => {
    const outer = crypto.randomUUID();
    const inner = crypto.randomUUID();
    const result = await contextOn(db).transaction(async (tx) => {
      await writeThenRefuse(tx, { id: outer, refuse: false });
      const joined = await tx.transaction((same) =>
        writeThenRefuse(same, { id: inner, refuse: true })
      );
      return joined;
    });
    expect(result).toBeRefused({ category: "rule" });
    expect(await written(outer)).toBe(0);
    expect(await written(inner)).toBe(0);
  });

  test("rolls back when the body throws, and answers the throw as its cause", async () => {
    const id = crypto.randomUUID();
    const thrown = new Error("connection lost");
    const result = await contextOn(db).transaction(async (tx) => {
      await writeThenRefuse(tx, { id, refuse: false });
      throw thrown;
    });
    expect(result).toBeRefused({ category: "internal", cause: thrown });
    expect(await written(id)).toBe(0);
  });

  test("answers a bare refusal its body returns", async () => {
    const id = crypto.randomUUID();
    const result = await contextOn(db).transaction(async (tx) => {
      await writeThenRefuse(tx, { id, refuse: false });
      return new ConflictRefusal({ message: "Job unavailable" });
    });
    expect(result).toBeRefused({
      category: "conflict",
      status: 409
    });
    expect(await written(id)).toBe(0);
  });

  test("commits a joined transaction with the outer one", async () => {
    const id = crypto.randomUUID();
    const result = await contextOn(db).transaction((tx) =>
      tx.transaction((same) => writeThenRefuse(same, { id, refuse: false }))
    );
    expect(result).toBeOk();
    expect(await written(id)).toBe(1);
  });

  test("rolls back what it wrote when the ctx.lacks refusal is returned, and names the page", async () => {
    const id = crypto.randomUUID();
    const result = await writeThenRequire(contextOn(db, journalViewer), { id });
    expect(result).toBeRefused({
      category: "forbidden",
      status: 403,
      reason: {
        code: "needsAccess",
        values: {
          pages: [{ page: "accounting.journalEntries", level: "Edit" }],
          match: "all"
        }
      }
    });
    expect(await written(id)).toBe(0);
  });

  // It runs as the caller, on another connection: its writes would stay.
  test("refuses the caller's client inside it", async () => {
    expect(
      await contextOn(db).transaction(async (tx) => tx.asCaller.supabase)
    ).toBeRefused({
      category: "internal",
      cause: expect.objectContaining({
        message: expect.stringContaining("not part of the transaction")
      })
    });
  });

  test("keeps the request's origin for its body", async () => {
    const result = await contextOn(db).transaction(async (tx) => tx.origin);
    expect(result.unwrap()).toEqual(origin);
  });
});
