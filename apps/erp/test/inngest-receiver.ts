// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** Vitest's global setup: accepts the events the code under test sends and
 *  drops them. With no dev server running, the Inngest SDK sends them to
 *  Inngest's cloud, and retries for five seconds when that refuses. */
export default async function setup() {
  // Each project runs the global setup; the workers inherit one URL.
  if (process.env.INNGEST_EVENT_API_BASE_URL) return;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const events: unknown = JSON.parse(body || "[]");
      const ids = Array.isArray(events) ? events.map((_, i) => `event-${i}`) : ["event-0"];
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ids, status: 200 }));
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
