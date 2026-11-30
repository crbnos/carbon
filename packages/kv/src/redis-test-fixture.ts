// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type Redis from "ioredis";
import RedisMock from "ioredis-mock";

// ioredis-mock keeps keys, hashes and TTLs (on the test's clock) and runs the
// Lua scripts. `client.ts` uses a connection that is already on the global, so
// importing this first puts the real client, fail-soft proxy included, on it.
/** The connection itself, for a test's setup and for reading what was stored. */
export const testRedis = new RedisMock({
  enableOfflineQueue: false
}) as unknown as Redis;

/** Cuts the connection (every command rejects) or restores it. */
export function setRedisReachable(reachable: boolean): void {
  Object.assign(testRedis, {
    connected: reachable,
    status: reachable ? "ready" : "reconnecting"
  });
}

setRedisReachable(true);
global.__redis = testRedis;
