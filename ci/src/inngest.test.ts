// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  inngestEventUrl,
  queuePermissionCacheFlush,
  sendInngestEvent
} from "./inngest";

test("builds the event URL on the workspace's base, or Inngest Cloud's", () => {
  assert.equal(inngestEventUrl(null, "k1"), "https://inn.gs/e/k1");
  assert.equal(
    inngestEventUrl("http://inngest:8288/", "k1"),
    "http://inngest:8288/e/k1"
  );
});

test("posts the named event with empty data, retrying a failed answer", async () => {
  const sent: { url: string; body: unknown }[] = [];
  let calls = 0;
  await sendInngestEvent(null, "k1", "carbon/permission-cache.flush", {
    fetchFn: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: ++calls < 2 ? 500 : 200 });
    }) as unknown as typeof fetch,
    wait: async () => {}
  });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], {
    url: "https://inn.gs/e/k1",
    body: { name: "carbon/permission-cache.flush", data: {} }
  });
});

test("throws once every attempt failed", async () => {
  await assert.rejects(
    sendInngestEvent(null, "k1", "carbon/permission-cache.flush", {
      fetchFn: (async () =>
        new Response(null, { status: 401 })) as unknown as typeof fetch,
      wait: async () => {}
    }),
    /Inngest answered 401/
  );
});

const workspace = { id: 7, inngest_base_url: null, inngest_event_key: "k1" };

test("queues the flush on the workspace's Inngest", async () => {
  const sent: string[] = [];
  await queuePermissionCacheFlush(workspace, {
    send: async (_base, key, name) => {
      sent.push(`${key}:${name}`);
    }
  });
  assert.deepEqual(sent, ["k1:carbon/permission-cache.flush"]);
});

test("skips a workspace with no event key, and only warns when the send fails", async () => {
  let calls = 0;
  const send = async () => {
    calls++;
    throw new Error("Inngest answered 500");
  };
  await queuePermissionCacheFlush(
    { ...workspace, inngest_event_key: null },
    { send }
  );
  assert.equal(calls, 0);
  await assert.doesNotReject(queuePermissionCacheFlush(workspace, { send }));
  assert.equal(calls, 1);
});
