// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { REGISTRY_HASH } from "@carbon/database/access";
import { beforeEach, describe, expect, it } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import { clearClaims, flushAllClaims } from "./users.server";

const keyOf = (userId: string) => `permissions:${REGISTRY_HASH}:${userId}`;

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
});

describe("clearClaims", () => {
  it("drops nothing for no users", async () => {
    await testRedis.hset(keyOf("bystander"), "c1", "{}");
    await clearClaims([]);
    expect(await testRedis.keys("*")).toEqual([keyOf("bystander")]);
  });

  it("returns the users whose claims Redis did not drop, without throwing", async () => {
    await testRedis.hset(keyOf("u1"), "c1", "{}");
    setRedisReachable(false);
    expect(await clearClaims(["u1", "u2"])).toEqual(["u1", "u2"]);
  });
});

describe("flushAllClaims", () => {
  // One past a SCAN batch, and an entry under an old registry hash.
  it("drops every user's claims under every registry hash, and no other key", async () => {
    const users = Array.from({ length: 1001 }, (_, i) => `user-${i}`);
    for (const user of users) await testRedis.hset(keyOf(user), "c1", "{}");
    await testRedis.hset("permissions:old-registry-hash:u1", "c1", "{}");
    await testRedis.set("flags:scope", "{}");

    expect(await flushAllClaims()).toBe(users.length + 1);
    expect(await testRedis.keys("*")).toEqual(["flags:scope"]);
  });

  it("throws when Redis does not answer, so the job retries", async () => {
    await testRedis.hset(keyOf("u1"), "c1", "{}");
    setRedisReachable(false);
    await expect(flushAllClaims()).rejects.toThrow("Redis did not answer");
  });
});
