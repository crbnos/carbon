// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../../../packages/kv/src/redis-test-fixture";
import { getImplementationSignals } from "./shared.service";

// Also gives this file modules of its own, which load with this Redis.
vi.stubGlobal("__redis", testRedis);

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
});

/** The signals of `companyId` when `owners` are the companies with rows in
 *  each table. */
function signals(companyId: string, owners: Record<string, string[]>) {
  const client = createClient<Database>("http://signals.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        const rows = (owners[url.pathname.split("/").at(-1)!] ?? []).filter(
          (owner) => url.searchParams.get("companyId") === `eq.${owner}`
        );
        return Response.json(rows.map((_, index) => ({ id: `${index}` })));
      }
    }
  });
  return getImplementationSignals(client, companyId);
}

const none = {
  hasItems: false,
  hasMakeMethod: false,
  hasJob: false,
  hasSalesOrder: false,
  hasTrackedEntity: false
};

it("remembers a signal once seen true, and still probes the others", async () => {
  const seen = { ...none, hasItems: true, hasJob: true };
  expect(await signals("c1", { item: ["c1"], job: ["c1"] })).toEqual(seen);
  expect(await signals("c1", {})).toEqual(seen);
  expect(await signals("c1", { salesOrder: ["c1"] })).toEqual({
    ...seen,
    hasSalesOrder: true
  });
  expect(await signals("c1", {})).toEqual({ ...seen, hasSalesOrder: true });
});

it("keeps one company's signals away from another's", async () => {
  await signals("c1", { item: ["c1"] });
  expect(await signals("c2", { item: ["c1"] })).toEqual(none);
});

it("probes everything when Redis is unavailable", async () => {
  await signals("c1", { job: ["c1"] });
  setRedisReachable(false);
  expect(await signals("c1", { item: ["c1"] })).toEqual({
    ...none,
    hasItems: true
  });
});
