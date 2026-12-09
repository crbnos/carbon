// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getJobDatabaseClient } from "@carbon/jobs/db";
import { startEventOutboxRelay } from "@carbon/jobs/event-outbox";
import { inngest } from "@carbon/lib/inngest";

const globalForRelay = globalThis as typeof globalThis & {
  __carbonEventOutboxRelay?: boolean;
};

/**
 * Sends the database's Inngest events from util."eventOutbox" within a second
 * of their commit. One per process; every ERP instance runs one, and they share
 * the table without sending an event twice.
 *
 * Not on Vercel: an instance frozen between requests cannot hold a LISTEN
 * connection, and the event-outbox cron sends there instead. Not under vitest,
 * which imports the server entry. `CARBON_EVENT_RELAY=off` turns it off.
 */
export function startEventOutboxRelayOnce() {
  if (process.env.VERCEL || process.env.VERCEL_DEPLOYMENT_ID) return;
  if (process.env.VITEST || process.env.CARBON_EVENT_RELAY === "off") return;
  const listenUrl = process.env.SUPABASE_DB_URL;
  if (!listenUrl || globalForRelay.__carbonEventOutboxRelay) return;
  globalForRelay.__carbonEventOutboxRelay = true;

  startEventOutboxRelay({
    db: getJobDatabaseClient(),
    send: (events) => inngest.send(events),
    listenUrl
  });
}
