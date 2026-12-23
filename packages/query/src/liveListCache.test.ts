// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { keepLiveLists, liveListKey } from "./liveList";

// A live list has no observer, so an app's default gcTime (the MES keeps
// TanStack's 5 minutes) would drop a picker's rows while the page is open.
it("keeps a live list in a cache whose default collects unused queries", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 5 * 60 * 1000 } }
  });
  keepLiveLists(client);

  const build = (queryKey: unknown[]) =>
    client.getQueryCache().build(client, { queryKey }).gcTime;

  expect([build(liveListKey("company-a", "items")), build(["other"])]).toEqual([
    Number.POSITIVE_INFINITY,
    5 * 60 * 1000
  ]);
});
