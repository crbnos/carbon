// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The API-key record behind every key-authenticated request, through its
// Redis cache.

import {
  apiKeyCacheKey,
  bustApiKeyCache,
  getApiKeyRecord,
  hashApiKey
} from "@carbon/auth/auth.server";
import { redis } from "@carbon/kv";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

/** An API key of `company` for `rawKey`, holding Sales at View. */
function insertKey(company: Company, rawKey: string) {
  const id = `${company.prefix}-key`;
  return seed(company, async (trx) => {
    await trx
      .insertInto("apiKey")
      .values({
        id,
        companyId: company.companyId,
        name: id,
        keyHash: hashApiKey(rawKey),
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("permission")
      .values({
        companyId: company.companyId,
        apiKeyId: id,
        module: "Sales",
        level: "View",
        createdBy: USER
      })
      .execute();
    return id;
  });
}

describe("getApiKeyRecord", () => {
  test("caches an unknown key as a negative and serves it without the database", async ({
    company
  }) => {
    const rawKey = `crbn_${company.prefix}-unknown`;
    const cacheKey = apiKeyCacheKey(hashApiKey(rawKey));
    try {
      expect(await getApiKeyRecord(rawKey)).toBeNull();
      expect(await redis.get(cacheKey)).toBe("null");
      expect(await redis.ttl(cacheKey)).toBeGreaterThan(0);
      expect(await redis.ttl(cacheKey)).toBeLessThanOrEqual(30);

      // The key exists now, but the cached verdict answers until it lapses.
      await insertKey(company, rawKey);
      expect(await getApiKeyRecord(rawKey)).toBeNull();
    } finally {
      await bustApiKeyCache(hashApiKey(rawKey));
    }
  });

  test("reads a key with its company's grants, and caches it", async ({
    company
  }) => {
    const rawKey = `crbn_${company.prefix}-known`;
    const id = await insertKey(company, rawKey);
    try {
      const record = await getApiKeyRecord(rawKey);

      expect(record).toMatchObject({
        id,
        companyId: company.companyId,
        companyGroupId: company.groupId,
        createdBy: USER,
        permissions: {
          "sales.quotes": {
            view: [company.companyId],
            create: [],
            update: [],
            delete: []
          },
          "parts.parts": { view: [], create: [], update: [], delete: [] }
        }
      });
      const cached = await redis.get(apiKeyCacheKey(hashApiKey(rawKey)));
      expect(JSON.parse(cached ?? "null")).toEqual(record);
    } finally {
      await bustApiKeyCache(hashApiKey(rawKey));
    }
  });
});
