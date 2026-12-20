// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { withRetry } from "./retry";

/** `<base>/e/<key>`, as the seed builds the database's event URL. */
function inngestEventUrl(baseUrl: string | null, eventKey: string) {
  return new URL(`e/${eventKey}`, baseUrl || "https://inn.gs/").href;
}

/** Posts one event to a workspace's Inngest; throws once the retries run out. */
export async function sendInngestEvent(
  baseUrl: string | null,
  eventKey: string,
  name: string,
  {
    fetchFn = fetch,
    wait
  }: {
    fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
    wait?: (ms: number) => Promise<unknown>;
  } = {}
): Promise<void> {
  const url = inngestEventUrl(baseUrl, eventKey);
  await withRetry(
    async () => {
      const response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, data: {} })
      });
      if (!response.ok) {
        throw new Error(`Inngest answered ${response.status}`);
      }
    },
    { attempts: 3, wait }
  );
}

// `PERMISSION_CACHE_FLUSH_EVENT` (packages/lib/src/events.ts); ci does not depend on @carbon/lib.
const PERMISSION_CACHE_FLUSH = "carbon/permission-cache.flush";

type FlushTarget = {
  id: number;
  inngest_base_url: string | null;
  inngest_event_key: string | null;
};

/**
 * Asks the workspace's ERP to clear every cached permission claim: a deploy can
 * change anyone's claims and cannot reach Redis. Never throws: a send that
 * fails only warns, since cached claims expire within the hour anyway.
 */
export async function queuePermissionCacheFlush(
  workspace: FlushTarget,
  { send = sendInngestEvent }: { send?: typeof sendInngestEvent } = {}
): Promise<void> {
  if (!workspace.inngest_event_key) {
    console.log(
      `⏭️  🔐 ${workspace.id} has no Inngest event key here: cached permissions expire within the hour`
    );
    return;
  }
  try {
    await send(
      workspace.inngest_base_url,
      workspace.inngest_event_key,
      PERMISSION_CACHE_FLUSH
    );
    console.log(`✅ 🔐 Queued the permission cache flush for ${workspace.id}`);
  } catch (e) {
    console.warn(
      `⚠️  🔐 Failed to queue the permission cache flush for ${workspace.id}: cached permissions expire within the hour`,
      e
    );
  }
}
