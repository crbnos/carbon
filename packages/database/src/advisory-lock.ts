// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";

export type AdvisoryLock<T> = { locked: true; result: T } | { locked: false };

export type AdvisoryLockOptions = {
  /** Wait up to this Postgres interval for another holder (lock_timeout),
   *  then throw. Without it, a held lock returns `{ locked: false }` at once. */
  wait?: string;
  /** How long the holder's connection may sit idle in its transaction, which
   *  is how long `fn` may take: Postgres then ends the session, releasing the
   *  lock, so a hung or frozen holder cannot keep it for ever. A Postgres
   *  interval: longer than `fn` ever takes (past it a second caller runs `fn`
   *  too), and shorter than the caller's own run limit, so its retry finds the
   *  lock free. */
  holdLimit: string;
};

/**
 * Runs `fn` while this caller holds a transaction advisory lock on `key`.
 *
 * For work outside the database (an email, a Stripe call) that two callers
 * must not do at once. A write that only needs a lock takes it inside its own
 * transaction instead (`pg_advisory_xact_lock`, as `lockCompanyPlanning` does).
 *
 * - The lock lives as long as the transaction it opens, which writes nothing:
 *   `fn` writes through its own client, so those writes commit as they happen,
 *   and the next holder reads them. Nothing `fn` did outside the database is
 *   undone by a rollback, because there is nothing to roll back.
 * - A holder whose worker dies loses its connection, and with it the lock. One
 *   that hangs keeps its connection, so `holdLimit` ends it.
 * - `db` must be a Kysely client, not a transaction: the lock is held on one
 *   connection of its pool for as long as `fn` runs.
 */
export async function withAdvisoryLock<T>(
  db: Kysely<KyselyDatabase>,
  key: string,
  fn: () => Promise<T>,
  options: AdvisoryLockOptions
): Promise<AdvisoryLock<T>> {
  let held: { locked: true; result: T } | undefined;
  try {
    return await db.transaction().execute(async (trx) => {
      if (options.wait) {
        await sql`SELECT set_config('lock_timeout', ${options.wait}, true)`.execute(
          trx
        );
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
          trx
        );
      } else {
        const lock = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked
        `.execute(trx);
        if (!lock.rows[0]?.locked) return { locked: false } as const;
      }
      // Only the holder ends itself: a waiter's wait is bounded by lock_timeout.
      await sql`SELECT set_config('idle_in_transaction_session_timeout', ${options.holdLimit}, true)`.execute(
        trx
      );
      held = { locked: true, result: await fn() };
      return held;
    });
  } catch (error) {
    // `fn` finished; only ending the transaction failed. A lost connection
    // releases the lock too, so `fn`'s outcome stands.
    if (held) return held;
    throw error;
  }
}

/**
 * Takes a transaction advisory lock on `key` inside `trx`, waiting for any
 * holder: writes that must run one at a time per key (one unit's step) queue
 * here, and the lock is released when `trx` ends.
 */
export async function lockInTransaction(
  trx: Kysely<KyselyDatabase>,
  key: string
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
    trx
  );
}
