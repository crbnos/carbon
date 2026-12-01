// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import {
  type ApiKeyRecord,
  apiKeyCacheKey,
  bustApiKeyCache,
  getApiKeyRecord,
  hashApiKey
} from "./api-key.server";

const KEY_ROW = {
  id: "key1",
  companyId: "c1",
  companyGroupId: "g1",
  createdBy: "u1",
  rateLimit: 60,
  rateLimitWindow: "1m",
  expiresAt: null
};

// What the select returns: the key with its grants embedded. A grant naming
// another company is ignored.
const DB_ROW = {
  ...KEY_ROW,
  permission: [
    { companyId: "c1", module: "Sales", page: null, level: "View" },
    { companyId: "c2", module: "Parts", page: null, level: "Full" }
  ]
};

// A module grant reaches every page of the module, and no module key.
const ROW = {
  ...KEY_ROW,
  permissions: expect.objectContaining({
    "sales.quotes": { view: ["c1"], create: [], update: [], delete: [] },
    "sales.customers": { view: ["c1"], create: [], update: [], delete: [] },
    "parts.parts": { view: [], create: [], update: [], delete: [] }
  })
} as unknown as ApiKeyRecord;

const KEY = "crbn_test_key";
const CACHE_KEY = apiKeyCacheKey(hashApiKey(KEY));

// PostgREST's answer to the apiKey lookup, and how many lookups reached it.
const db = {
  reads: 0,
  respond: (): Response => json(DB_ROW)
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
  db.reads = 0;
  db.respond = () => json(DB_ROW);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== "/rest/v1/apiKey") return json({}, 404);
    db.reads++;
    return db.respond();
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("getApiKeyRecord", () => {
  it("reads the database on a miss and caches the record for 30 seconds", async () => {
    expect(await getApiKeyRecord(KEY)).toEqual(ROW);
    expect(db.reads).toBe(1);
    expect(await testRedis.ttl(CACHE_KEY)).toBe(30);
    expect(JSON.parse((await testRedis.get(CACHE_KEY)) ?? "null")).toEqual(ROW);
  });

  it("serves a cached record without reading the database", async () => {
    const record = { ...KEY_ROW, permissions: {} };
    await testRedis.set(CACHE_KEY, JSON.stringify(record));

    expect(await getApiKeyRecord(KEY)).toEqual(record);
    expect(db.reads).toBe(0);
  });

  it("caches an unknown key as a negative and serves it without the database", async () => {
    db.respond = () =>
      json(
        { code: "PGRST116", message: "no rows", details: null, hint: null },
        406
      );

    expect(await getApiKeyRecord(KEY)).toBeNull();
    expect(await testRedis.get(CACHE_KEY)).toBe("null");
    expect(await testRedis.ttl(CACHE_KEY)).toBe(30);

    expect(await getApiKeyRecord(KEY)).toBeNull();
    expect(db.reads).toBe(1);
  });

  // A blip must not reject a valid key for the whole TTL.
  it("does not cache the null from a failed lookup", async () => {
    db.respond = () =>
      json(
        {
          code: "57P01",
          message: "terminating connection",
          details: null,
          hint: null
        },
        500
      );

    expect(await getApiKeyRecord(KEY)).toBeNull();
    expect(await testRedis.keys("*")).toEqual([]);
  });

  // A database the permission migrations have not reached has no `permission`
  // table to embed: the key's old scopes stand in, and nothing is cached.
  it("reads the old scopes, uncached, when the database has no grants yet", async () => {
    db.respond = () => {
      if (db.reads === 1)
        return json(
          {
            code: "PGRST200",
            message: "no relationship apiKey → permission",
            details: null,
            hint: null
          },
          400
        );
      return json({
        ...KEY_ROW,
        scopes: { sales_view: ["c1"], parts_update: ["c2"] }
      });
    };

    expect(await getApiKeyRecord(KEY)).toEqual(ROW);
    expect(db.reads).toBe(2);
    expect(await testRedis.keys("*")).toEqual([]);
  });

  it("falls through to the database when Redis is down", async () => {
    setRedisReachable(false);

    await expect(getApiKeyRecord(KEY)).resolves.toEqual(ROW);
    expect(db.reads).toBe(1);
  });
});

describe("bustApiKeyCache", () => {
  it("deletes the cache entry for the key hash", async () => {
    await testRedis.set(apiKeyCacheKey("abc"), "null");

    await bustApiKeyCache("abc");

    expect(await testRedis.exists(apiKeyCacheKey("abc"))).toBe(0);
  });
});
