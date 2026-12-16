// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { REGISTRY_HASH } from "@carbon/database/access";
import { beforeEach, describe, expect, it } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import { clearClaims } from "./users.server";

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
});
