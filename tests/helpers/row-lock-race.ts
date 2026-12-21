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
  TableNode,
  type Transaction
} from "kysely";
import { vi } from "vitest";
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

/** Waits until any connection waits on a lock `blocker` holds, or until
 *  `finished()`. For a write whose connection the test cannot name: a pool's,
 *  or PostgREST's. `monitor` is a connection of its own: the worker's may be
 *  the one that waits. */
export async function waitUntilAnyBlockedBy(
  monitor: Db,
  blocker: number,
  finished: () => boolean
) {
  await vi.waitUntil(
    async () => {
      if (finished()) return true;
      const { rows } = await sql<{ blocked: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE ${blocker} = ANY(pg_blocking_pids(pid))
      ) AS blocked
    `.execute(monitor);
      return rows[0]?.blocked;
    },
    { timeout: 15_000, interval: 20 }
  );
}

/** Runs every post at once, each on its own connection, while another
 *  connection holds `FOR UPDATE` on one row. The row is released only when
 *  every post waits on a lock, so they all read before any of them writes:
 *  without a lock of their own on that row, each acts on the same stale read.
 *  Returns the posts' results in order. */
export async function raceBehindRowLock<T>(
  connect: Connect,
  row: {
    table: "trackedEntity" | "materialRequest" | "jobOperation" | "serviceJob";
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
      started.push(...posts.map((post, i) => post(connections[i]!)));
      await vi.waitUntil(
        async () => {
          const waiting = await sql<{ count: number }>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(trx);
          return waiting.rows[0]!.count === posts.length;
        },
        { timeout: 15_000, interval: 25 }
      );
    });
    return await Promise.all(started);
  } finally {
    await Promise.allSettled(started);
  }
}

/** Runs `post` on its own connection while another connection's transaction
 *  has made `write` and not committed, so the post reads what was there
 *  before. The write commits once the post waits on a lock it holds; returns
 *  the post's result. */
export async function postWhileWriteHeld<T>(
  connect: Connect,
  write: (trx: Transaction<KyselyDatabase>) => Promise<unknown>,
  post: (db: Db) => Promise<T>
): Promise<T> {
  const holder = await connect();
  const poster = await connect();
  const monitor = await connect();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let written!: () => void;
  const writing = new Promise<void>((resolve) => {
    written = resolve;
  });
  let holding: Promise<void> | undefined;
  let posting: Promise<T> | undefined;
  try {
    const holderPid = await backendPid(holder);
    const posterPid = await backendPid(poster);
    holding = holder.transaction().execute(async (trx) => {
      await write(trx);
      written();
      await released;
    });
    void holding.catch(() => {});
    await Promise.race([writing, holding]);

    const pending = post(poster);
    posting = pending;
    let finished = false;
    void pending.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      }
    );
    await waitUntilBlocked(monitor, holderPid, posterPid, () => finished);
    release();
    await holding;
    return await pending;
  } finally {
    release();
    await holding?.catch(() => {});
    await posting?.catch(() => {});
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
