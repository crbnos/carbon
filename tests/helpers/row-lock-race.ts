// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import {
  AliasNode,
  type KyselyPlugin,
  type OperationNode,
  type QueryId,
  RawNode,
  type RootOperationNode,
  SelectQueryNode,
  sql,
  TableNode
} from "kysely";
import { expect, vi } from "vitest";
import type { Connect } from "./database";

type Db = Kysely<KyselyDatabase>;

/** The server process of a one-connection pool. */
export async function backendPid(db: Db) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(db);
  return rows[0]!.pid;
}

/** Waits until `waiter` waits on a lock `blocker` holds, or until
 *  `finished()`: a post that never takes the lock does not wait, and
 *  finishes on what it read before. */
export async function waitUntilBlocked(
  monitor: Db,
  blocker: number,
  waiter: number,
  finished: () => boolean = () => false
) {
  await vi.waitUntil(
    async () => {
      if (finished()) return true;
      const { rows } = await sql<{ blocked: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE pid = ${waiter} AND ${blocker} = ANY(pg_blocking_pids(pid))
      ) AS blocked
    `.execute(monitor);
      return rows[0]?.blocked;
    },
    { timeout: 15_000, interval: 20 }
  );
}

/** Waits for connections queued behind `blocker`, directly or behind another
 *  waiter, or until `finished()`. For writers whose connections the test
 *  cannot name, such as PostgREST's. */
export async function waitUntilAnyBlockedBy(
  monitor: Db,
  blocker: number,
  finished: () => boolean,
  count = 1
) {
  await vi.waitUntil(
    async () => {
      if (finished()) return true;
      const { rows } = await sql<{ blocked: boolean }>`
      WITH RECURSIVE waiting AS (
        SELECT ${blocker}::int AS pid
        UNION
        SELECT a.pid FROM pg_stat_activity a, waiting w
        WHERE w.pid = ANY(pg_blocking_pids(a.pid))
      )
      SELECT count(*) - 1 >= ${count} AS blocked FROM waiting
    `.execute(monitor);
      return rows[0]?.blocked;
    },
    { timeout: 15_000, interval: 20 }
  );
}

/** Holds a row lock until the expected number of edits are queued behind it. */
export async function runBehindWrite<T>(
  connect: Connect,
  monitor: Db,
  write: (trx: Db) => Promise<unknown>,
  edit: () => Promise<T>,
  count = 1
): Promise<T> {
  const holder = await connect();
  const { pending } = await holder.transaction().execute(async (trx) => {
    const blocker = await backendPid(trx);
    await write(trx);
    let finished = false;
    const pending = edit().finally(() => {
      finished = true;
    });
    await waitUntilAnyBlockedBy(monitor, blocker, () => finished, count);
    expect(finished, "the edit must wait for the competing write").toBe(false);
    return { pending };
  });
  return pending;
}

/** Runs the posts in order, each on its own connection and started once the
 *  one before waits on a lock, while another connection holds `FOR UPDATE` on
 *  one row. The row is released only when every post waits, so they all read
 *  before any of them writes: without a lock of their own on that row, each
 *  acts on the same stale read. Returns the posts' results in order. */
export async function raceBehindRowLock<T>(
  connect: Connect,
  row: {
    table:
      | "trackedEntity"
      | "materialRequest"
      | "jobOperation"
      | "jobMaterial"
      | "serviceJob"
      | "employee"
      | "contact"
      | "address";
    id: string;
  },
  posts: Array<(db: Db) => Promise<T>>
): Promise<T[]> {
  const holder = await connect();
  const connections = await Promise.all(posts.map(() => connect()));
  const started: Promise<T>[] = [];
  try {
    const pids = await Promise.all(connections.map(backendPid));
    await holder.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM ${sql.table(row.table)} WHERE "id" = ${row.id} FOR UPDATE`.execute(
        trx
      );
      for (const [i, post] of posts.entries()) {
        started.push(post(connections[i]!));
        await vi.waitUntil(
          async () => {
            const waiting = await sql<{ count: number }>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(trx);
            return waiting.rows[0]!.count === started.length;
          },
          { timeout: 15_000, interval: 25 }
        );
      }
    });
    return await Promise.all(started);
  } finally {
    await Promise.allSettled(started);
  }
}

/** The first table a raw query names (`sql.table` nests it in a raw node). */
function rawTable(node: OperationNode): string | undefined {
  if (TableNode.is(node)) return node.table.identifier.name;
  if (!RawNode.is(node)) return undefined;
  for (const parameter of node.parameters) {
    const table = rawTable(parameter);
    if (table) return table;
  }
  return undefined;
}

/** The table a select reads first, through any alias: the builder's first
 *  `from`, or the first `sql.table` of a raw query that starts as a select
 *  (`many`, `single`). */
function firstTable(node: RootOperationNode): string | undefined {
  if (RawNode.is(node)) {
    if (!/^\s*select\b/i.test(node.sqlFragments[0] ?? "")) return undefined;
    return rawTable(node);
  }
  if (!SelectQueryNode.is(node)) return undefined;
  const from = node.from?.froms[0];
  const table = from && AliasNode.is(from) ? from.node : from;
  return table && TableNode.is(table) ? table.table.identifier.name : undefined;
}

/** `db`, but `between` runs once: after the `nth` select from `table` has
 *  returned its rows and before the code that ran it reads them. Work that
 *  lands between an operation's read and what it does with it. */
export function pausingAfterSelect(
  db: Db,
  table: string,
  between: () => Promise<void>,
  nth = 1
): Db {
  const matching = new WeakSet<QueryId>();
  let seen = 0;
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      if (firstTable(node) === table) matching.add(queryId);
      return node;
    },
    async transformResult({ result, queryId }) {
      if (matching.has(queryId) && ++seen === nth) await between();
      return result;
    }
  };
  return db.withPlugin(plugin);
}

/** `work`, or a failure naming `what` after `ms`: a write paused inside
 *  another's lock would otherwise wait for it forever. */
export async function within<T>(
  work: Promise<T>,
  ms: number,
  what: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not finish within ${ms} ms`)),
      ms
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
