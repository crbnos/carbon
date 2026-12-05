// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { Transaction } from "kysely";
import { sql } from "kysely";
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

/** Runs every post at once, each on its own connection, while another
 *  connection holds `FOR UPDATE` on one row. The row is released only when
 *  every post waits on a lock, so they all read before any of them writes:
 *  without a lock of their own on that row, each acts on the same stale read.
 *  Returns the posts' results in order. */
export async function raceBehindRowLock<T>(
  connect: Connect,
  row: { table: "trackedEntity"; id: string },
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
