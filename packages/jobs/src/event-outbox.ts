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
const MAX_BACKOFF_SECONDS = 300;
/** Single sends that fail in a row before a drain stops: Inngest is down. */
const MAX_SINGLE_FAILURES = 3;
/** A row this old is dropped, so a deployment without Inngest does not grow
 *  the table forever. pg_net dropped such an event at once. */
export const RETENTION = "3 days";

type Claimed = OutboxEvent & { attempts: number; createdAt: string };

async function claim(db: Db, limit: number) {
  const { rows } = await sql<Claimed>`
    WITH due AS (
      SELECT id FROM util."eventOutbox"
       WHERE "availableAt" <= clock_timestamp()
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
 * attempts.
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
           SET "availableAt" = clock_timestamp()
                 + make_interval(secs => least(power(2, o.attempts), ${MAX_BACKOFF_SECONDS})),
               "lastError" = ${String(error).slice(0, 1000)}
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

/** Drops events older than RETENTION, which no relay could send. */
export async function pruneEventOutbox(db: Db): Promise<number> {
  const result = await sql`
    DELETE FROM util."eventOutbox"
     WHERE "createdAt" < clock_timestamp() - ${RETENTION}::interval`.execute(
    db
  );
  const dropped = Number(result.numAffectedRows ?? 0);
  if (dropped > 0) {
    logger.error("Dropped {dropped} outbox events older than {retention}", {
      dropped,
      retention: RETENTION
    });
  }
  return dropped;
}

export type RelayOptions = {
  db: Db;
  send: SendEvents;
  /** A session connection: LISTEN does not work through a transaction pooler. */
  listenUrl: string;
  /** How often it drains without a notification, in case one was missed. */
  pollMs?: number;
};

const PRUNE_EVERY_MS = 60 * 60 * 1000;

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
  let prunedAt = 0;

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
          if (Date.now() - prunedAt > PRUNE_EVERY_MS) {
            prunedAt = Date.now();
            await pruneEventOutbox(db);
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
