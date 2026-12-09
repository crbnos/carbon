// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type SendEvents,
  startEventOutboxRelay
} from "@carbon/jobs/event-outbox";
import { Inngest } from "inngest";
import { Kysely, PostgresDialect } from "kysely";
import { type Client, Pool } from "pg";
import { localDatabaseUrl } from "./database-url";

export type Transport = "pg_net" | "outbox";

export type DatabaseEvent = {
  /** The Inngest event id: the outbox row's, none from pg_net. */
  id?: string;
  name: string;
  data: Record<string, unknown>;
  receivedAt: number;
};

/**
 * Stands in for the Inngest event API that the database sends to through
 * `util.send_inngest_event`, over `transport`. pg_net sends from beside the
 * database, not from the test process, so the receiver listens on every
 * interface: the address the test's own connection comes from is the host as
 * the database sees it. For the outbox, a relay runs in the test process and
 * sends through the Inngest SDK, as the ERP's does.
 */
export async function startDatabaseEventSink(
  pg: Client,
  transport: Transport,
  { wrapSend = (send: SendEvents) => send } = {}
) {
  const received: DatabaseEvent[] = [];
  let refusals = 0;
  let status = 200;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const receivedAt = Date.now();
      response.statusCode = status;
      response.setHeader("content-type", "application/json");
      if (status !== 200) {
        refusals++;
        return response.end('{"error":"refused"}');
      }
      const events = [JSON.parse(body || "[]")].flat() as DatabaseEvent[];
      received.push(
        ...events.map(({ id, name, data }) => ({ id, name, data, receivedAt }))
      );
      response.end(
        JSON.stringify({ ids: events.map((_, i) => `e${i}`), status: 200 })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const { port } = server.address() as AddressInfo;
  const { rows } = await pg.query<{ host: string }>(
    "SELECT host(inet_client_addr()) AS host"
  );
  const base = `http://${rows[0]?.host}:${port}`;

  const previousUrl = await currentEventUrl(pg);
  await setEventUrl(pg, `${base}/e/test`);
  await setTransport(pg, transport);

  let relay: { stop(): Promise<void> } | undefined;
  let pool: Pool | undefined;
  const startRelay = (send: SendEvents) => {
    pool ??= new Pool({ connectionString: localDatabaseUrl(), max: 4 });
    return startEventOutboxRelay({
      db: new Kysely({ dialect: new PostgresDialect({ pool }) }),
      send,
      listenUrl: localDatabaseUrl(),
      // Short, so a retry after a refusal comes within a test's patience.
      pollMs: 500
    });
  };
  const inngest = new Inngest({
    id: "database-events-test",
    baseUrl: base,
    eventKey: "test",
    isDev: false
  });
  const sendViaInngest: SendEvents = (events) => inngest.send(events);
  if (transport === "outbox") {
    // A relay outside the test (a dev ERP on this database) would take the
    // test's events and send them elsewhere.
    const { rows: listeners } = await pg.query(
      "SELECT pid FROM pg_stat_activity WHERE query ILIKE 'LISTEN event_outbox%'"
    );
    if (listeners.length > 0) {
      await setTransport(pg, "pg_net");
      throw new Error(
        "Another event outbox relay is listening on this database: stop the ERP, or start it with CARBON_EVENT_RELAY=off"
      );
    }
    relay = startRelay(wrapSend(sendViaInngest));
  }

  const named = (name: string) => received.filter((e) => e.name === name);

  return {
    /** Every event of that name received so far. */
    named,
    /** Requests the receiver refused so far. */
    refusals: () => refusals,
    /** The first event of that name, waiting up to `ms` for it. */
    async next(name: string, ms = 10_000): Promise<DatabaseEvent> {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        const event = named(name)[0];
        if (event) return event;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`no ${name} event within ${ms} ms`);
    },
    /** Answers every request with `code` until set back to 200. */
    respondWith(code: number) {
      status = code;
    },
    /** One more relay on the same table, as a second ERP instance. */
    startAnotherRelay: () => startRelay(sendViaInngest),
    /** No event API: pg_net has no URL. The outbox keeps the event either way. */
    unconfigure: () => setEventUrl(pg, null),
    reconfigure: () => setEventUrl(pg, `${base}/e/test`),
    async close() {
      await relay?.stop();
      await setTransport(pg, "pg_net");
      await setEventUrl(pg, previousUrl);
      await pg.query(
        `DELETE FROM util."eventOutbox" WHERE name LIKE 'test/database-events.%'`
      );
      await pool?.end();
      server.closeAllConnections();
      server.close();
    }
  };
}

async function setTransport(pg: Client, transport: Transport) {
  await pg.query(`UPDATE util."eventTransport" SET transport = $1`, [
    transport
  ]);
}

// Where the pg_net transport reads the event API's address.
async function currentEventUrl(pg: Client): Promise<string | null> {
  const { rows } = await pg.query<{ url: string }>(
    "SELECT decrypted_secret AS url FROM vault.decrypted_secrets WHERE name = 'inngest_event_url'"
  );
  return rows[0]?.url ?? null;
}

async function setEventUrl(pg: Client, url: string | null): Promise<void> {
  if (url === null) {
    await pg.query(
      "DELETE FROM vault.secrets WHERE name = 'inngest_event_url'"
    );
  } else {
    await pg.query("SELECT public.set_inngest_event_url($1)", [url]);
  }
}
