// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Sends what util.send_inngest_event wrote to util."eventOutbox" to Inngest.
 *
 * A relay claims rows for a lease in one statement, sends them, and deletes
 * them. No transaction is open while it waits on Inngest. Several relays share
 * the table: SKIP LOCKED gives each its own rows. If a relay dies before it
 * deletes, the lease runs out and another sends the row again, with the same
 * event id, which Inngest drops as a duplicate: delivery is at least once and,
 * within Inngest's 24-hour window, exactly once.
 */

import { getLogger } from "@carbon/logger";
import { type Kysely, sql } from "kysely";
import pg from "pg";

const logger = getLogger("jobs", "event-outbox");

export type OutboxEvent = {
  id: string;
  name: string;
  data: Record<string, unknown>;
};
export type SendEvents = (events: OutboxEvent[]) => Promise<unknown>;

// Any Kysely: the queries name only util."eventOutbox", which the generated
// types do not cover.
type Db = Kysely<any>;

const BATCH_SIZE = 100;
/** Under Inngest's request body limit, so a batch of large events is split. */
const MAX_BATCH_BYTES = 256 * 1024;
/** How long a claim is held. A send that outlasts it (the SDK retries with
 *  backoff) lets another relay send the row again: same id, so Inngest drops
 *  the copy, and the late relay's failure update skips the reclaimed row. */
const LEASE_SECONDS = 120;
/** Sends before a row is dead-lettered: about 14 hours of retries. */
export const MAX_ATTEMPTS = 25;
/** The backoff doubles from 1 s to this, each wait jittered by ±25% so that
 *  rows refused together are not retried together. */
const MAX_BACKOFF_SECONDS = 3600;
/** Single sends that fail in a row before a drain stops: Inngest is down. */
const MAX_SINGLE_FAILURES = 3;
/** How long a dead-lettered row is kept after it fails, to be looked into. */
const DEAD_RETENTION = "30 days";
const PRUNE_BATCH = 200;
const PRUNE_MAX_BATCHES = 100;
/** A due row nothing has claimed for this long means no relay is running. */
const STALLED_MINUTES = 10;

type Claimed = OutboxEvent & { attempts: number; createdAt: string };

async function claim(db: Db, limit: number) {
  const { rows } = await sql<Claimed>`
    WITH due AS (
      SELECT id FROM util."eventOutbox"
       WHERE "failedAt" IS NULL AND "availableAt" <= clock_timestamp()
       ORDER BY "availableAt"
       LIMIT ${limit}
         FOR UPDATE SKIP LOCKED
    )
    UPDATE util."eventOutbox" o
       SET "availableAt" = clock_timestamp() + make_interval(secs => ${LEASE_SECONDS}),
           attempts = o.attempts + 1
      FROM due
     WHERE o.id = due.id
    RETURNING o.id, o.name, o.data, o.attempts, o."createdAt"`.execute(db);
  // In the order they were written; UPDATE ... RETURNING promises none.
  return rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** Consecutive runs of events whose JSON stays under MAX_BATCH_BYTES. */
function chunks(events: Claimed[]) {
  const out: Claimed[][] = [];
  let current: Claimed[] = [];
  let bytes = 0;
  for (const event of events) {
    const size = Buffer.byteLength(JSON.stringify(event.data)) + 256;
    if (current.length > 0 && bytes + size > MAX_BATCH_BYTES) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(event);
    bytes += size;
  }
  if (current.length > 0) out.push(current);
  return out;
}

const strip = ({ id, name, data }: OutboxEvent): OutboxEvent => ({
  id,
  name,
  data
});

/**
 * Sends a claimed batch. If the batch is refused, sends its events one at a
 * time, so one event Inngest will never take does not hold back the rest;
 * stops at MAX_SINGLE_FAILURES failures in a row, which means Inngest itself is
 * failing. Returns what was sent and what failed, with the last error.
 */
async function sendBatch(events: Claimed[], send: SendEvents) {
  const sent: Claimed[] = [];
  const failed: Claimed[] = [];
  let error: unknown;
  for (const chunk of chunks(events)) {
    if (failed.length > 0) {
      failed.push(...chunk);
      continue;
    }
    try {
      await send(chunk.map(strip));
      sent.push(...chunk);
      continue;
    } catch (e) {
      error = e;
    }
    let streak = chunk.length > 1 ? 0 : MAX_SINGLE_FAILURES;
    for (const event of chunk) {
      if (streak >= MAX_SINGLE_FAILURES) {
        failed.push(event);
        continue;
      }
      try {
        await send([strip(event)]);
        sent.push(event);
        streak = 0;
      } catch (e) {
        error = e;
        failed.push(event);
        streak += 1;
      }
    }
  }
  return { sent, failed, error };
}

/**
 * Sends every due event, a batch at a time, until none is left or a send
 * fails. A failed event comes due again after a backoff that doubles with its
 * attempts, until its MAX_ATTEMPTS-th failure dead-letters it.
 */
export async function drainEventOutbox(
  db: Db,
  send: SendEvents
): Promise<{ sent: number; failed: number }> {
  let total = 0;
  for (;;) {
    const events = await claim(db, BATCH_SIZE);
    if (events.length === 0) return { sent: total, failed: 0 };
    const { sent, failed, error } = await sendBatch(events, send);
    if (sent.length > 0) {
      await sql`DELETE FROM util."eventOutbox"
                 WHERE id = ANY(${sent.map((e) => e.id)}::uuid[])`.execute(db);
      total += sent.length;
    }
    if (failed.length > 0) {
      // Matching attempts leaves alone a row whose lease ran out and that
      // another relay has claimed since.
      await sql`
        UPDATE util."eventOutbox" o
           SET "availableAt" = clock_timestamp() + make_interval(secs =>
                 least(power(2, o.attempts - 1), ${MAX_BACKOFF_SECONDS})
                   * (0.75 + random() * 0.5)),
               "lastError" = ${String(error).slice(0, 1000)},
               "failedAt" = CASE WHEN o.attempts >= ${MAX_ATTEMPTS}
                                 THEN clock_timestamp() END
          FROM unnest(${failed.map((e) => e.id)}::uuid[],
                      ${failed.map((e) => e.attempts)}::int[]) AS f(id, attempts)
         WHERE o.id = f.id AND o.attempts = f.attempts`.execute(db);
      logger.warning("Sending {count} outbox events failed; they are retried", {
        count: failed.length,
        error
      });
      return { sent: total, failed: failed.length };
    }
    if (events.length < BATCH_SIZE) return { sent: total, failed: 0 };
  }
}

export type DeadEvent = {
  id: string;
  name: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
};

/**
 * Logs, as an error, every dead-lettered row not yet reported, and marks it
 * reported in the same statement, so concurrent callers report each row once.
 * Also logs an error while a due row has waited STALLED_MINUTES unclaimed: no
 * relay and no cron is sending.
 */
export async function reportEventOutboxFailures(
  db: Db
): Promise<{ dead: DeadEvent[]; stalledSince: string | null }> {
  const { rows: dead } = await sql<DeadEvent>`
    WITH due AS (
      SELECT id FROM util."eventOutbox"
       WHERE "failedAt" IS NOT NULL AND "alertedAt" IS NULL
       ORDER BY "failedAt"
       LIMIT 100
         FOR UPDATE SKIP LOCKED
    )
    UPDATE util."eventOutbox" o
       SET "alertedAt" = clock_timestamp()
      FROM due
     WHERE o.id = due.id
    RETURNING o.id, o.name, o.attempts, o."lastError", o."createdAt"`.execute(
    db
  );
  if (dead.length > 0) {
    logger.error(
      "{count} database events were dead-lettered after {attempts} failed sends",
      { count: dead.length, attempts: MAX_ATTEMPTS, events: dead }
    );
  }

  // The claim's partial index answers this without reading the table.
  const { rows } = await sql<{ stalledSince: string | null }>`
    SELECT min("availableAt") AS "stalledSince" FROM util."eventOutbox"
     WHERE "failedAt" IS NULL
    HAVING min("availableAt") < clock_timestamp() - make_interval(mins => ${STALLED_MINUTES})`.execute(
    db
  );
  const stalledSince = rows[0]?.stalledSince ?? null;
  if (stalledSince) {
    logger.error(
      "Database events have waited since {stalledSince} to be sent",
      {
        stalledSince
      }
    );
  }
  return { dead, stalledSince };
}

/** Deletes dead-lettered rows past DEAD_RETENTION, PRUNE_BATCH at a time so no
 *  one statement holds many locks; a larger backlog continues next time. */
export async function pruneEventOutbox(db: Db): Promise<number> {
  let pruned = 0;
  for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
    const result = await sql`
      DELETE FROM util."eventOutbox" WHERE id IN (
        SELECT id FROM util."eventOutbox"
         WHERE "failedAt" < clock_timestamp() - ${DEAD_RETENTION}::interval
         LIMIT ${PRUNE_BATCH})`.execute(db);
    const deleted = Number(result.numAffectedRows ?? 0);
    pruned += deleted;
    if (deleted < PRUNE_BATCH) break;
  }
  if (pruned > 0) {
    logger.info(
      "Deleted {pruned} dead-lettered outbox events past {retention}",
      {
        pruned,
        retention: DEAD_RETENTION
      }
    );
  }
  return pruned;
}

/** Reports failures, then prunes: the relay runs it every few minutes, the
 *  Inngest cron every minute. Safe to run anywhere at once. */
export async function maintainEventOutbox(db: Db) {
  const { dead, stalledSince } = await reportEventOutboxFailures(db);
  const pruned = await pruneEventOutbox(db);
  return { reported: dead.length, stalledSince, pruned };
}

export type RelayOptions = {
  db: Db;
  send: SendEvents;
  /** A session connection: LISTEN does not work through a transaction pooler. */
  listenUrl: string;
  /** How often it drains without a notification, in case one was missed. */
  pollMs?: number;
};

const MAINTAIN_EVERY_MS = 5 * 60 * 1000;

/**
 * Drains on every NOTIFY event_outbox (the commit of a transaction that wrote
 * an event) and every `pollMs`. One drain runs at a time; a notification during
 * a drain runs one more after it.
 */
export function startEventOutboxRelay({
  db,
  send,
  listenUrl,
  pollMs = 10_000
}: RelayOptions) {
  let stopped = false;
  let pending = true;
  let wake: (() => void) | undefined;
  let listener: pg.Client | undefined;
  let maintainedAt = 0;

  const kick = () => {
    pending = true;
    wake?.();
  };

  async function listen() {
    while (!stopped) {
      // keepAlive notices a connection that died without a reset.
      const client = new pg.Client({
        connectionString: listenUrl,
        keepAlive: true
      });
      // Attached before connecting and never removed: pg can emit "error"
      // more than once when a socket fails, and an unhandled one would throw.
      const lost = new Promise<void>((resolve) => {
        client.on("error", (error) => {
          logger.warning("Event outbox listener lost its connection", {
            error
          });
          resolve();
        });
        client.on("end", () => resolve());
      });
      try {
        await client.connect();
        await client.query("LISTEN event_outbox");
        listener = client;
        client.on("notification", kick);
        // Events written while it was not listening.
        kick();
        await lost;
      } catch (error) {
        logger.warning("Event outbox listener could not connect", { error });
      } finally {
        listener = undefined;
        await client.end().catch(() => undefined);
      }
      if (!stopped) await new Promise((r) => setTimeout(r, 5_000));
    }
  }

  async function run() {
    while (!stopped) {
      if (pending) {
        pending = false;
        try {
          await drainEventOutbox(db, send);
          // Here too, not only in the Inngest cron: without Inngest that never runs.
          if (Date.now() - maintainedAt > MAINTAIN_EVERY_MS) {
            maintainedAt = Date.now();
            await maintainEventOutbox(db);
          }
        } catch (error) {
          logger.warning("Event outbox drain failed", { error });
        }
        continue;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          pending = true;
          resolve();
        }, pollMs);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wake = undefined;
    }
  }

  void listen();
  const running = run();
  return {
    async stop() {
      stopped = true;
      wake?.();
      await listener?.end().catch(() => undefined);
      await running;
    }
  };
}
