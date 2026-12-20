// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import assert from "node:assert/strict";
import { test } from "node:test";

import { queuePermissionCacheFlush, sendInngestEvent } from "./inngest";

/** A fetch that answers each call with the next status, and the requests it got. */
const answering = (...statuses: number[]) => {
  const sent: { url: string; body: unknown }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(null, { status: statuses[sent.length - 1] ?? 200 });
  };
  return { sent, fetchFn };
};

const noWait = async () => {};

test("posts the named event with empty data to Inngest Cloud, retrying a failed answer", async () => {
  const { sent, fetchFn } = answering(500, 200);
  await sendInngestEvent(null, "k1", "carbon/permission-cache.flush", {
    fetchFn,
    wait: noWait
  });
  const request = {
    url: "https://inn.gs/e/k1",
    body: { name: "carbon/permission-cache.flush", data: {} }
  };
  assert.deepEqual(sent, [request, request]);
});

test("posts to the workspace's own Inngest when it has a base URL", async () => {
  const { sent, fetchFn } = answering(200);
  await sendInngestEvent(
    "http://inngest:8288/",
    "k1",
    "carbon/permission-cache.flush",
    { fetchFn, wait: noWait }
  );
  assert.deepEqual(
    sent.map((request) => request.url),
    ["http://inngest:8288/e/k1"]
  );
});

test("throws once every attempt failed", async () => {
  const { sent, fetchFn } = answering(401, 401, 401);
  await assert.rejects(
    sendInngestEvent(null, "k1", "carbon/permission-cache.flush", {
      fetchFn,
      wait: noWait
    }),
    /Inngest answered 401/
  );
  assert.equal(sent.length, 3);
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

const failingSend = () => {
  let calls = 0;
  const send = async () => {
    calls++;
    throw new Error("Inngest answered 500");
  };
  return { send, calls: () => calls };
};

test("skips a workspace with no event key", async () => {
  const { send, calls } = failingSend();
  await queuePermissionCacheFlush(
    { ...workspace, inngest_event_key: null },
    { send }
  );
  assert.equal(calls(), 0);
});

test("only warns when the send fails", async () => {
  const { send, calls } = failingSend();
  await assert.doesNotReject(queuePermissionCacheFlush(workspace, { send }));
  assert.equal(calls(), 1);
});
