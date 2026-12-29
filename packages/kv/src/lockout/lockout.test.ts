// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Redis } from "ioredis";
import RedisMock from "ioredis-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountLockout,
  DEFAULT_BASE_LOCK_SECONDS,
  DEFAULT_MAX_ATTEMPTS,
  evaluateLockFromPttl,
  lockDurationSeconds,
  maxAttemptsForRateLimit
} from "./lockout";

describe("lockDurationSeconds", () => {
  it("is 0 for a non-lock (level < 1)", () => {
    expect(lockDurationSeconds(0)).toBe(0);
    expect(lockDurationSeconds(-3)).toBe(0);
    expect(lockDurationSeconds(Number.NaN)).toBe(0);
  });

  it("floors a fractional level", () => {
    expect(lockDurationSeconds(2.9)).toBe(DEFAULT_BASE_LOCK_SECONDS * 2);
  });
});

describe("evaluateLockFromPttl", () => {
  it("reports locked with ceil(seconds) for a positive TTL", () => {
    expect(evaluateLockFromPttl(59_400)).toEqual({
      locked: true,
      retryAfterSeconds: 60
    });
    expect(evaluateLockFromPttl(1)).toEqual({
      locked: true,
      retryAfterSeconds: 1
    });
  });
});

describe("AccountLockout", () => {
  const START = 1_704_067_620_000; // 2024-01-01T00:07:00Z, mid-window
  const NOT_LOCKED = { locked: false, retryAfterSeconds: 0 };
  const lockedFor = (retryAfterSeconds: number) => ({
    locked: true,
    retryAfterSeconds
  });

  let redis: Redis;
  let lockout: AccountLockout;

  async function fail(times: number) {
    const results = [];
    for (let i = 0; i < times; i++) {
      results.push(await lockout.recordFailure("user@x.com"));
    }
    return results;
  }

  // The real window scripts run on ioredis-mock, as in ratelimit.test.ts; only
  // the clock is faked.
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    redis = new RedisMock() as unknown as Redis;
    await redis.flushall();
    lockout = new AccountLockout({ redis, maxAttempts: 2 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("allows five failures in the window by default, then locks for a minute", async () => {
    lockout = new AccountLockout({ redis });
    expect(await fail(6)).toEqual([
      NOT_LOCKED,
      NOT_LOCKED,
      NOT_LOCKED,
      NOT_LOCKED,
      NOT_LOCKED,
      lockedFor(60)
    ]);
  });

  it("is one account however the email is written", async () => {
    await lockout.recordFailure("User@X.com ");
    await lockout.recordFailure("USER@x.com");
    expect(await lockout.recordFailure("user@x.com")).toEqual(lockedFor(60));
    expect(await lockout.status(" USER@X.COM")).toEqual(lockedFor(60));
    expect(await lockout.status("other@x.com")).toEqual(NOT_LOCKED);
  });

  it("fails open when Redis throws", async () => {
    await fail(3);
    vi.spyOn(redis, "pttl").mockRejectedValue(new Error("connection refused"));
    expect(await lockout.status("user@x.com")).toEqual(NOT_LOCKED);
    expect(await fail(1)).toEqual([NOT_LOCKED]);
  });

  it("says an attempt it could not count was not counted", async () => {
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("connection refused"));
    expect(await fail(1)).toEqual([{ ...NOT_LOCKED, unavailable: true }]);
  });
});

describe("maxAttemptsForRateLimit", () => {
  it("is a quarter of RATE_LIMIT, never below the default", () => {
    expect(maxAttemptsForRateLimit(10)).toBe(DEFAULT_MAX_ATTEMPTS);
    expect(maxAttemptsForRateLimit(1000)).toBe(250);
    expect(maxAttemptsForRateLimit(30)).toBe(8);
    expect(maxAttemptsForRateLimit(Number.NaN)).toBe(DEFAULT_MAX_ATTEMPTS);
  });
});
