// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, createUi } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// A page reads its pickers' lists, then joins the channels that keep them
// current. No message is replayed, so a row added between the two reaches the
// page only when it asks for what it missed once it has joined.
test("a customer added while a page is still joining its live updates is in the page's picker", async ({
  carbon,
  page,
  baseURL
}) => {
  const other = await page.context().newPage();
  const releaseJoins = Promise.withResolvers<void>();
  await other.routeWebSocket(/\/realtime\/v1\//, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage(async (message) => {
      await releaseJoins.promise;
      server.send(message);
    });
  });
  const listsRead = other.waitForRequest(/\/rpc\/table_changes_since/);
  await createApp(other, baseURL ?? "").goto("/x/contract/new");
  await listsRead;

  const customer = await carbon.customer.create();
  releaseJoins.resolve();

  await createUi(other).fill("customerId", customer.name);
  await other.close();
});

/** A Phoenix message as Realtime sends text: join ref, ref, topic, event, payload. */
type Frame = [
  string | null,
  string | null,
  string,
  string,
  { status?: string }
];

// Realtime closes a channel it stops serving (too many messages a second, an
// expired token), and Phoenix never joins a closed channel again by itself. A
// row added after the close reaches the page only when the page joins again
// and asks for what it missed.
test("a customer added after the server closed a page's customer channel is in the page's picker", async ({
  carbon,
  page,
  baseURL
}) => {
  const other = await page.context().newPage();
  const joined = Promise.withResolvers<{
    topic: string;
    joinRef: string;
    toPage: (message: string) => void;
  }>();
  await other.routeWebSocket(/\/realtime\/v1\//, (socket) => {
    const server = socket.connectToServer();
    let join: { topic: string; joinRef: string } | undefined;
    socket.onMessage((message) => {
      server.send(message);
      if (typeof message !== "string" || join) return;
      const [joinRef, , topic, event] = JSON.parse(message) as Frame;
      if (event === "phx_join" && topic.endsWith(":customer") && joinRef) {
        join = { topic, joinRef };
      }
    });
    server.onMessage((message) => {
      socket.send(message);
      if (typeof message !== "string" || !join) return;
      const [, ref, topic, event, payload] = JSON.parse(message) as Frame;
      if (
        event === "phx_reply" &&
        topic === join.topic &&
        ref === join.joinRef &&
        payload.status === "ok"
      ) {
        joined.resolve({ ...join, toPage: (close) => socket.send(close) });
      }
    });
  });
  await createApp(other, baseURL ?? "").goto("/x/contract/new");
  const { topic, joinRef, toPage } = await joined.promise;
  toPage(JSON.stringify([joinRef, joinRef, topic, "phx_close", {}]));

  const customer = await carbon.customer.create();

  await createUi(other).fill("customerId", customer.name);
  await other.close();
});
