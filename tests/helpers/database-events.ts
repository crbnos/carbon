// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Client } from "pg";

export type DatabaseEvent = {
  name: string;
  data: Record<string, unknown>;
  receivedAt: number;
};

/**
 * Stands in for the Inngest event API that the database sends to through
 * `util.send_inngest_event`, whichever transport carries the event. The
 * sender runs beside the database, not in the test process, so the receiver
 * listens on every interface. The address the test's own connection comes from
 * is the host as the database sees it.
 */
export async function startDatabaseEventSink(pg: Client) {
  const received: DatabaseEvent[] = [];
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
      if (status !== 200) return response.end('{"error":"refused"}');
      const events = [JSON.parse(body || "[]")].flat() as DatabaseEvent[];
      received.push(
        ...events.map(({ name, data }) => ({ name, data, receivedAt }))
      );
      response.end(
        JSON.stringify({ ids: events.map((_, i) => `e${i}`), status: 200 })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const { port } = server.address() as AddressInfo;
  const {
    rows: [{ host }]
  } = (await pg.query("SELECT host(inet_client_addr()) AS host")) as {
    rows: [{ host: string }];
  };
  const url = `http://${host}:${port}/e/test`;

  const previous = await currentEventUrl(pg);
  await setEventUrl(pg, url);

  const named = (name: string) => received.filter((e) => e.name === name);

  return {
    url,
    /** Every event of that name received so far. */
    named,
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
    /** Points the database at no event API, as a deployment without Inngest. */
    unconfigure: () => setEventUrl(pg, null),
    reconfigure: () => setEventUrl(pg, url),
    async close() {
      await setEventUrl(pg, previous);
      server.closeAllConnections();
      server.close();
    }
  };
}

// Where the pg_net transport reads the event API's address. The outbox
// transport changes only these two functions.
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
