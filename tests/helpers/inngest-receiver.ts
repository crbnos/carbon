// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fastForwarding } from "./time";

type ReceivedEvent = { name: string; data: Record<string, unknown> };
type Data = Record<string, string>;

const holds = (event: ReceivedEvent, data: Data) =>
  Object.entries(data).every(([key, value]) => event.data?.[key] === value);

/** The events the code under test sent whose data holds every field of
 *  `data`, oldest first. The worker's tests share the receiver, so name the
 *  test's own company (or another of its random ids). */
export const receivedEvents = (data: Data): ReceivedEvent[] =>
  globalThis.inngestReceiver.received.filter((event) => holds(event, data));

/** Runs `fn` while the receiver refuses the events `receivedEvents(data)`
 *  would return: their send rejects, after the SDK's retries. The SDK tries
 *  five times, 1.5 s of backoff in all, which `fastForwarding` shortens. */
export async function refusingEvents<T>(
  data: Data,
  fn: () => Promise<T>
): Promise<T> {
  const { refused } = globalThis.inngestReceiver;
  refused.add(data);
  try {
    return await fastForwarding(fn);
  } finally {
    refused.delete(data);
  }
}

export type InngestReceiver = Awaited<ReturnType<typeof startInngestReceiver>>;

/** Accepts the events the code under test sends and keeps them, for the
 *  environment. With no dev server running, the Inngest SDK sends them to
 *  Inngest's cloud, and retries for five seconds when that refuses. */
export async function startInngestReceiver() {
  const received: ReceivedEvent[] = [];
  const refused = new Set<Data>();
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      const events: ReceivedEvent[] = [JSON.parse(body || "[]")].flat();
      if (events.some((event) => [...refused].some((r) => holds(event, r)))) {
        response.statusCode = 500;
        response.end(JSON.stringify({ error: "Refused", status: 500 }));
        return;
      }
      received.push(...events.map(({ name, data }) => ({ name, data })));
      const ids = events.map((_, i) => `event-${i}`);
      response.end(JSON.stringify({ ids, status: 200 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    refused,
    close() {
      server.closeAllConnections();
      server.close();
    }
  };
}
