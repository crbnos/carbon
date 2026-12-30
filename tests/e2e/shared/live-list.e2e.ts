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
