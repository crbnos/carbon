// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type ReceivedEvent = { name: string; data: Record<string, unknown> };

/** The events the code under test sent whose data holds every field of
 *  `data`, oldest first. The receiver is shared by every test of the run, so
 *  name the test's own company (or another of its random ids). */
export async function receivedEvents(
  data: Record<string, string>
): Promise<ReceivedEvent[]> {
  const response = await fetch(
    `${process.env.INNGEST_EVENT_API_BASE_URL}/?${new URLSearchParams(data)}`
  );
  return response.json();
}

/** Runs `fn` while the receiver refuses the events `receivedEvents(data)`
 *  would return: their send rejects, after the SDK's retries. */
export async function refusingEvents<T>(
  data: Record<string, string>,
  fn: () => Promise<T>
): Promise<T> {
  const url = `${process.env.INNGEST_EVENT_API_BASE_URL}/?${new URLSearchParams(data)}`;
  await fetch(url, { method: "PUT" });
  try {
    return await fn();
  } finally {
    await fetch(url, { method: "DELETE" });
  }
}

/** Vitest's global setup: accepts the events the code under test sends and
 *  keeps them for `receivedEvents`. With no dev server running, the Inngest SDK sends them to
 *  Inngest's cloud, and retries for five seconds when that refuses. */
export default async function setup() {
  // Each project runs the global setup; the workers inherit one URL.
  if (process.env.INNGEST_EVENT_API_BASE_URL) return;
  const received: ReceivedEvent[] = [];
  const refused = new Set<string>();
  const holds = ({ data }: ReceivedEvent, search: string) =>
    [...new URLSearchParams(search)].every(
      ([key, value]) => data?.[key] === value
    );
  const server = createServer((request, response) => {
    const { search } = new URL(request.url ?? "/", "http://receiver");
    response.setHeader("content-type", "application/json");
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (request.method === "GET") {
        const matching = received.filter((event) => holds(event, search));
        response.end(JSON.stringify(matching));
      } else if (request.method === "PUT") {
        refused.add(search);
        response.end();
      } else if (request.method === "DELETE") {
        refused.delete(search);
        response.end();
      } else {
        const events: ReceivedEvent[] = [JSON.parse(body || "[]")].flat();
        if (events.some((event) => [...refused].some((r) => holds(event, r)))) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: "Refused", status: 500 }));
          return;
        }
        received.push(...events.map(({ name, data }) => ({ name, data })));
        const ids = events.map((_, i) => `event-${i}`);
        response.end(JSON.stringify({ ids, status: 200 }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  process.env.INNGEST_EVENT_API_BASE_URL = `http://127.0.0.1:${port}`;
  return () => {
    delete process.env.INNGEST_EVENT_API_BASE_URL;
    server.closeAllConnections();
    server.close();
  };
}
