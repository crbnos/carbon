// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  permissionCacheFlushEvent,
  syncInngestThenFlush
} from "~/utils/inngest-self-sync.server";

// A release can add the flush job, and Inngest drops an event no registered
// function takes: the booted ERP flushes only once its own sync succeeded.
function boot(status: number, failSend = false) {
  const sent: unknown[] = [];
  return {
    sent,
    run: syncInngestThenFlush({
      put: async () => new Response(null, { status }),
      send: async (event) => {
        sent.push(event);
        if (failSend) throw new Error("Inngest answered 500");
      },
      buildId: "abc123",
      wait: () => Promise.resolve()
    })
  };
}

describe("syncInngestThenFlush", () => {
  it("sends one flush, keyed by the build, after Inngest registered the functions", async () => {
    const { sent, run } = boot(200);
    await run;
    expect(sent).toEqual([
      {
        name: "carbon/permission-cache.flush",
        id: "permission-cache-flush:abc123",
        data: {}
      }
    ]);
  });

  it("sends no flush when the sync never succeeds", async () => {
    const { sent, run } = boot(500);
    await run;
    expect(sent).toEqual([]);
  });

  it("never fails boot when the send fails", async () => {
    const { sent, run } = boot(200, true);
    await expect(run).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
  });
});

describe("permissionCacheFlushEvent", () => {
  it("has no id without a build, so each boot flushes", () => {
    expect(permissionCacheFlushEvent(undefined)).toEqual({
      name: "carbon/permission-cache.flush",
      data: {}
    });
  });
});
