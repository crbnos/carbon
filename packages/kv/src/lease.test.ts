// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// First, so `client.ts` finds the mock connection on the global.
import "./redis-test-fixture";
import { beforeEach, describe, expect, it } from "vitest";
import { acquireLease, releaseLease, renewLease, withLease } from "./lease";
import { setRedisReachable, testRedis } from "./redis-test-fixture";

// The real scripts and the app's fail-soft client, on ioredis-mock.

// Real clock: renewing every sixth of the lease tolerates a loaded CI runner.
const KEY = "lease:test";
const LEASE_MS = 300;
const RENEW_MS = 50;
const PAST_LEASE_MS = LEASE_MS + 100;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquiredOwner() {
  const result = await acquireLease(KEY, LEASE_MS);
  if (result.status !== "acquired") throw new Error("expected to acquire");
  return result.owner;
}

describe("lease", () => {
  beforeEach(async () => {
    setRedisReachable(true);
    await testRedis.flushall();
  });

  it("lets exactly one caller hold it", async () => {
    await acquiredOwner();
    expect(await acquireLease(KEY, LEASE_MS)).toEqual({ status: "held" });
  });

  it("reports an unreachable Redis as unavailable, not as held", async () => {
    setRedisReachable(false);
    expect(await acquireLease(KEY, LEASE_MS)).toEqual({
      status: "unavailable"
    });
  });

  it("frees itself when the lease runs out", async () => {
    await acquiredOwner();
    await sleep(PAST_LEASE_MS);
    expect((await acquireLease(KEY, LEASE_MS)).status).toBe("acquired");
  });

  it("never lets a holder whose lease lapsed release or extend a newer holder's lease", async () => {
    const stale = await acquiredOwner();
    await sleep(PAST_LEASE_MS);
    const newer = await acquiredOwner();

    await releaseLease(KEY, stale);
    expect(await renewLease(KEY, stale, LEASE_MS)).toBe(false);
    expect((await acquireLease(KEY, LEASE_MS)).status).toBe("held");

    await releaseLease(KEY, newer);
    expect((await acquireLease(KEY, LEASE_MS)).status).toBe("acquired");
  });

  it("stays held while the work outlasts several leases, then releases", async () => {
    const owner = await acquiredOwner();
    let duringWork = "unset";

    await withLease(
      KEY,
      owner,
      { leaseMs: LEASE_MS, renewMs: RENEW_MS },
      async () => {
        await sleep(LEASE_MS * 3);
        duringWork = (await acquireLease(KEY, LEASE_MS)).status;
      }
    );

    expect(duringWork).toBe("held");
    expect((await acquireLease(KEY, LEASE_MS)).status).toBe("acquired");
  });

  it("releases when the work throws", async () => {
    const owner = await acquiredOwner();
    await expect(
      withLease(
        KEY,
        owner,
        { leaseMs: LEASE_MS, renewMs: RENEW_MS },
        async () => {
          throw new Error("work failed");
        }
      )
    ).rejects.toThrow("work failed");
    expect((await acquireLease(KEY, LEASE_MS)).status).toBe("acquired");
  });
});
