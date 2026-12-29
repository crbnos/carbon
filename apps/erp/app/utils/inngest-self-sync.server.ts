// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CARBON_COMMIT_SHA } from "@carbon/env";
import { sleep } from "@carbon/lib/async";
import { PERMISSION_CACHE_FLUSH_EVENT } from "@carbon/lib/events";
import { getLogger } from "@carbon/logger";

const log = getLogger("erp", "inngest-self-sync");

const MAX_ATTEMPTS = 10;
const RETRY_DELAY_MS = 2_000;

type PermissionCacheFlushEvent = {
  name: typeof PERMISSION_CACHE_FLUSH_EVENT;
  id?: string;
  data: Record<string, never>;
};

/**
 * One id per build, so every task of a build sends one flush between them
 * (Inngest skips an event whose id it has seen). With no build id, each boot
 * flushes: harmless, a flush only deletes cached claims.
 */
export function permissionCacheFlushEvent(
  buildId: string | undefined
): PermissionCacheFlushEvent {
  return buildId
    ? {
        name: PERMISSION_CACHE_FLUSH_EVENT,
        id: `permission-cache-flush:${buildId}`,
        data: {}
      }
    : { name: PERMISSION_CACHE_FLUSH_EVENT, data: {} };
}

// A PUT to our own serve endpoint is Inngest's registration handshake — the
// same request `ci/src/post-deploy.ts` curls from CI after a deploy. Doing it here
// too means a freshly booted task (deploy, ECS reschedule, autoscale-out)
// re-syncs itself immediately instead of waiting on that external job, which
// only fires after a "Deploy Apps" success on `main`. `serveHost` (set from
// INNGEST_SERVE_HOST/ERP_URL in the route) already fixes the URL Inngest is
// told to call back on, so hitting our own loopback address here is
// equivalent to CI hitting the public one.
async function syncInngest(
  put: () => Promise<Response>,
  wait: (ms: number) => Promise<unknown>
): Promise<boolean> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await put();
      if (response.ok) {
        log.info(
          "Inngest self-sync succeeded on attempt {attempt} ({status})",
          {
            attempt,
            status: response.status
          }
        );
        return true;
      }
      log.warning(
        "Inngest self-sync got {status} on attempt {attempt}/{maxAttempts}",
        { status: response.status, attempt, maxAttempts: MAX_ATTEMPTS }
      );
    } catch (error) {
      // Expected for the first attempt or two — the HTTP server isn't
      // listening yet when this fires at module load.
      log.debug("Inngest self-sync attempt {attempt}/{maxAttempts} failed", {
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        error
      });
    }
    await wait(RETRY_DELAY_MS);
  }

  log.error(
    "Inngest self-sync failed after {maxAttempts} attempts — functions may be stale in Inngest until the next deploy or manual sync",
    { maxAttempts: MAX_ATTEMPTS }
  );
  return false;
}

/**
 * Registers this ERP's Inngest functions, then sends the permission cache
 * flush: the release may be the one that adds `permission-cache-flush`, and
 * Inngest drops an event no registered function takes. The task that
 * registered is the one that sends, so no other task's sync can race it.
 * Never throws: a failed send only warns, cached claims expire within the hour.
 */
export async function syncInngestThenFlush({
  put,
  send,
  buildId,
  wait = sleep
}: {
  put: () => Promise<Response>;
  send: (event: PermissionCacheFlushEvent) => Promise<unknown>;
  buildId: string | undefined;
  wait?: (ms: number) => Promise<unknown>;
}): Promise<void> {
  if (!(await syncInngest(put, wait))) return;
  try {
    await send(permissionCacheFlushEvent(buildId));
    log.info("Queued the permission cache flush for build {buildId}", {
      buildId
    });
  } catch (error) {
    log.warning(
      "Failed to queue the permission cache flush: cached permissions expire within the hour",
      { buildId, error }
    );
  }
}

const globalForInngestSync = globalThis as typeof globalThis & {
  __carbonInngestSyncStarted?: boolean;
};

/**
 * Fire-and-forget: never awaited by callers, never allowed to affect server
 * boot or liveness either way. Only runs in real production boots
 * (`NODE_ENV=production` — ECS/SST and self-hosted Swarm) — local dev already
 * points a self-hosted Inngest server at `/api/inngest` via `--sdk-url`, and
 * this must never fire during `vitest` runs that import the server entry.
 *
 * Skipped on Vercel (`VERCEL_DEPLOYMENT_ID`, same check `server/app.ts` uses):
 * a serverless function has no persistent port to self-connect to, so this
 * would just retry against a closed connection on every cold start. Vercel's
 * own Inngest integration syncs via a deploy webhook instead, and
 * `ci/src/post-deploy.ts` sends a Vercel ERP's flush — see
 * `.claude/rules/sst-deployment-infrastructure.md`.
 */
export function scheduleInngestSelfSync(
  send: (event: PermissionCacheFlushEvent) => Promise<unknown>
) {
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.VERCEL_DEPLOYMENT_ID) return;
  if (globalForInngestSync.__carbonInngestSyncStarted) return;
  globalForInngestSync.__carbonInngestSyncStarted = true;

  const port = process.env.PORT || "3000";
  void syncInngestThenFlush({
    put: () => fetch(`http://127.0.0.1:${port}/api/inngest`, { method: "PUT" }),
    send,
    // ECS sets it from IMAGE_TAG; self-host from its .env when set.
    buildId: CARBON_COMMIT_SHA || undefined
  });
}
