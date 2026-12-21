// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { beforeEach, describe, expect, it } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import {
  type ApiKeyRecord,
  apiKeyCacheKey,
  bustApiKeyCache,
  isApiKeyVerdict,
  legacyApiKeyRecord,
  toApiKeyRecord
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

// A module grant reaches every page of the module, and no module key.
const RECORD = {
  ...KEY_ROW,
  permissions: expect.objectContaining({
    "sales.quotes": { view: ["c1"], create: [], update: [], delete: [] },
    "sales.customers": { view: ["c1"], create: [], update: [], delete: [] },
    "parts.parts": { view: [], create: [], update: [], delete: [] }
  })
} as unknown as ApiKeyRecord;

const postgrestError = (code: string) => ({
  code,
  message: code,
  details: null,
  hint: null
});

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
});

describe("isApiKeyVerdict", () => {
  it.each([
    ["a found key", null, true],
    ["no such key", postgrestError("PGRST116"), true],
    // A blip must not reject a valid key for the whole TTL.
    ["a dropped connection", postgrestError("57P01"), false],
    // A database the permission migrations have not reached.
    ["no permission table to embed", postgrestError("PGRST200"), false]
  ])(
    "caches the lookup only when it is the database's verdict: %s",
    (_, error, verdict) => {
      expect(isApiKeyVerdict(error)).toBe(verdict);
    }
  );
});

describe("toApiKeyRecord", () => {
  it("expands the key's grants in its own company and ignores another company's", () => {
    expect(
      toApiKeyRecord({
        ...KEY_ROW,
        permission: [
          { companyId: "c1", module: "Sales", page: null, level: "View" },
          { companyId: "c2", module: "Parts", page: null, level: "Full" }
        ]
      })
    ).toEqual(RECORD);
  });
});

describe("legacyApiKeyRecord", () => {
  it("reads the old scopes as grants in the key's company", () => {
    expect(
      legacyApiKeyRecord({
        ...KEY_ROW,
        scopes: { sales_view: ["c1"], parts_update: ["c2"] }
      })
    ).toEqual(RECORD);
  });
});

describe("bustApiKeyCache", () => {
  it("deletes the cache entry for the key hash", async () => {
    await testRedis.set(apiKeyCacheKey("abc"), "null");

    await bustApiKeyCache("abc");

    expect(await testRedis.exists(apiKeyCacheKey("abc"))).toBe(0);
  });
});
