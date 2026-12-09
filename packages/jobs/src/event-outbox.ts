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
/** Longer than a send can take: Inngest's SDK gives up well before. */
const LEASE_SECONDS = 60;
const MAX_BACKOFF_SECONDS = 300;
/** A row this old is dropped, so a deployment without Inngest does not grow
 *  the table forever. pg_net dropped such an event at once. */
export const RETENTION = "3 days";

async function claim(db: Db, limit: number) {
  const { rows } = await sql<OutboxEvent & { createdAt: string }>`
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
    RETURNING o.id, o.name, o.data, o."createdAt"`.execute(db);
  // In the order they were written; UPDATE ... RETURNING promises none.
  return rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/**
 * Sends every due event, a batch at a time, until none is left or a send
 * fails. A failed batch comes due again after a backoff that doubles with its
 * attempts.
 */
export async function drainEventOutbox(
  db: Db,
  send: SendEvents
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  for (;;) {
    const events = await claim(db, BATCH_SIZE);
    if (events.length === 0) return { sent, failed: 0 };
    const ids = events.map((e) => e.id);
    try {
      await send(events.map(({ id, name, data }) => ({ id, name, data })));
    } catch (error) {
      await sql`
        UPDATE util."eventOutbox"
           SET "availableAt" = clock_timestamp()
                 + make_interval(secs => least(power(2, attempts), ${MAX_BACKOFF_SECONDS})),
               "lastError" = ${String(error).slice(0, 1000)}
         WHERE id = ANY(${ids}::uuid[])`.execute(db);
      logger.warning("Sending {count} outbox events failed; they are retried", {
        count: events.length,
        error
      });
      return { sent, failed: events.length };
    }
    await sql`DELETE FROM util."eventOutbox" WHERE id = ANY(${ids}::uuid[])`.execute(
      db
    );
    sent += events.length;
    if (events.length < BATCH_SIZE) return { sent, failed: 0 };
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

  const kick = () => {
    pending = true;
    wake?.();
  };

  async function listen() {
    while (!stopped) {
      const client = new pg.Client({ connectionString: listenUrl });
      try {
        await client.connect();
        await client.query("LISTEN event_outbox");
        listener = client;
        client.on("notification", kick);
        // Events written while it was not listening.
        kick();
        await new Promise<void>((resolve) => {
          client.once("error", (error) => {
            logger.warning("Event outbox listener lost its connection", {
              error
            });
            resolve();
          });
          client.once("end", () => resolve());
        });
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
