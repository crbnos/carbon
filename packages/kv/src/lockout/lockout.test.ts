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
  DEFAULT_MAX_LOCK_SECONDS,
  evaluateLockFromPttl,
  lockDurationSeconds,
  maxAttemptsForRateLimit,
  normalizeLoginIdentifier
} from "./lockout";

describe("normalizeLoginIdentifier", () => {
  it("lowercases and trims so one account has one key", () => {
    expect(normalizeLoginIdentifier("  Foo@Example.COM ")).toBe(
      "foo@example.com"
    );
    expect(normalizeLoginIdentifier("foo@example.com")).toBe("foo@example.com");
    expect(normalizeLoginIdentifier("FOO@EXAMPLE.COM")).toBe("foo@example.com");
  });
});

describe("lockDurationSeconds", () => {
  it("is 0 for a non-lock (level < 1)", () => {
    expect(lockDurationSeconds(0)).toBe(0);
    expect(lockDurationSeconds(-3)).toBe(0);
    expect(lockDurationSeconds(Number.NaN)).toBe(0);
  });

  it("doubles per level from the base", () => {
    expect(lockDurationSeconds(1)).toBe(DEFAULT_BASE_LOCK_SECONDS); // 60
    expect(lockDurationSeconds(2)).toBe(DEFAULT_BASE_LOCK_SECONDS * 2); // 120
    expect(lockDurationSeconds(3)).toBe(DEFAULT_BASE_LOCK_SECONDS * 4); // 240
    expect(lockDurationSeconds(4)).toBe(DEFAULT_BASE_LOCK_SECONDS * 8); // 480
  });

  it("caps at the max", () => {
    expect(lockDurationSeconds(99)).toBe(DEFAULT_MAX_LOCK_SECONDS);
  });

  it("honors custom base/max", () => {
    expect(lockDurationSeconds(1, { baseLockSeconds: 30 })).toBe(30);
    expect(lockDurationSeconds(3, { baseLockSeconds: 30 })).toBe(120);
    expect(
      lockDurationSeconds(10, { baseLockSeconds: 30, maxLockSeconds: 90 })
    ).toBe(90);
  });

  it("floors a fractional level", () => {
    expect(lockDurationSeconds(2.9)).toBe(DEFAULT_BASE_LOCK_SECONDS * 2);
  });
});

describe("evaluateLockFromPttl", () => {
  it("treats missing (-2) and no-expiry (-1) and <=0 as unlocked", () => {
    expect(evaluateLockFromPttl(-2)).toEqual({
      locked: false,
      retryAfterSeconds: 0
    });
    expect(evaluateLockFromPttl(-1)).toEqual({
      locked: false,
      retryAfterSeconds: 0
    });
    expect(evaluateLockFromPttl(0)).toEqual({
      locked: false,
      retryAfterSeconds: 0
    });
  });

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

  it("counts down an active lock and lifts it when it runs out", async () => {
    await fail(3);
    vi.setSystemTime(START + 20_000);
    expect(await lockout.status("user@x.com")).toEqual(lockedFor(40));
    vi.setSystemTime(START + 60_000);
    expect(await lockout.status("user@x.com")).toEqual(NOT_LOCKED);
  });

  it("doubles the lock on a repeat offense, up to the cap, with fresh attempts each time", async () => {
    lockout = new AccountLockout({
      redis,
      maxAttempts: 2,
      maxLockSeconds: 200
    });
    let now = START;
    const locks = [];
    for (let offense = 0; offense < 4; offense++) {
      const [, beforeLock, lock] = await fail(3);
      expect(beforeLock).toEqual(NOT_LOCKED);
      locks.push(lock?.retryAfterSeconds);
      now += (lock?.retryAfterSeconds ?? 0) * 1000;
      vi.setSystemTime(now - 1000);
      expect(await lockout.status("user@x.com")).toEqual(lockedFor(1));
      vi.setSystemTime(now);
    }
    expect(locks).toEqual([60, 120, 200, 200]);
  });

  it("forgets earlier offenses after a day", async () => {
    await fail(3);
    vi.setSystemTime(START + 24 * 60 * 60 * 1000);
    expect((await fail(3)).at(-1)).toEqual(lockedFor(60));
  });

  it("reports the lock without counting an attempt against it", async () => {
    await fail(3);
    expect(await fail(4)).toEqual(Array(4).fill(lockedFor(60)));
    vi.setSystemTime(START + 60_000);
    // Nothing was counted while locked: the full allowance is back.
    expect(await fail(2)).toEqual([NOT_LOCKED, NOT_LOCKED]);
  });

  it("locks a concurrent burst once, so one burst is one offense", async () => {
    await fail(2);
    const burst = await Promise.all(
      Array.from({ length: 8 }, () => lockout.recordFailure("user@x.com"))
    );
    expect(burst).toEqual(Array(8).fill(lockedFor(60)));
    vi.setSystemTime(START + 60_000);
    // The second offense, not the ninth.
    expect((await fail(3)).at(-1)).toEqual(lockedFor(120));
  });

  it("clears the lock, the attempts and the escalation on reset", async () => {
    await fail(3);
    await lockout.reset("USER@x.com");
    expect(await lockout.status("user@x.com")).toEqual(NOT_LOCKED);
    expect(await fail(3)).toEqual([NOT_LOCKED, NOT_LOCKED, lockedFor(60)]);
  });

  it("does not report a lock whose write did not land", async () => {
    await fail(2);
    // The fail-soft client answers null when Redis is unreachable.
    vi.spyOn(redis, "set").mockResolvedValueOnce(null as never);
    expect(await fail(1)).toEqual([NOT_LOCKED]);
    // Nothing escalated: the next failure is a first offense.
    expect(await fail(1)).toEqual([lockedFor(60)]);
  });

  it("fails open when Redis throws", async () => {
    await fail(3);
    vi.spyOn(redis, "pttl").mockRejectedValue(new Error("connection refused"));
    expect(await lockout.status("user@x.com")).toEqual(NOT_LOCKED);
    expect(await fail(1)).toEqual([NOT_LOCKED]);
  });

  it("gives back a counted attempt, so it never adds up to a lock", async () => {
    await fail(2);
    await lockout.refund("User@X.com");
    expect(await fail(2)).toEqual([NOT_LOCKED, lockedFor(60)]);
  });

  it("keeps each prefix's attempts apart", async () => {
    const code = new AccountLockout({
      redis,
      maxAttempts: 1,
      prefix: "@carbon/lockout-code"
    });
    await code.recordFailure("user@x.com");
    expect(await code.recordFailure("user@x.com")).toEqual(lockedFor(60));
    expect(await lockout.status("user@x.com")).toEqual(NOT_LOCKED);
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
