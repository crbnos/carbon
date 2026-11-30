// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ActionFunctionArgs } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../../../packages/kv/src/redis-test-fixture";
import { action } from "./login.verify-code";

// Also gives this file modules of its own, which load with this Redis.
vi.stubGlobal("__redis", testRedis);

/** Auth's answer to a code, and what was counted before each one it checked. */
let answer: () => Response | Promise<never>;
let countedBefore: string[][];
vi.stubGlobal("fetch", async () => {
  countedBefore.push(await testRedis.keys("@carbon/lockout-code*"));
  return answer();
});

const session = () =>
  Response.json({
    access_token: "a",
    refresh_token: "r",
    token_type: "bearer",
    expires_in: 3600,
    user: { id: "u" }
  });
const failure = (status: number, code: string) => () =>
  Response.json({ code, msg: code, error_code: code }, { status });
const wrongCode = failure(403, "otp_expired");

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
  countedBefore = [];
  answer = session;
});

/** The sign-in buckets' window is shared by an IP: each attempt has its own. */
let ip = 0;
async function post(email = "a@x.com") {
  const form = new FormData();
  form.set("email", email);
  form.set("code", "123456");
  const res = (await action({
    request: new Request("http://localhost/api/login/verify-code", {
      method: "POST",
      headers: { "x-forwarded-for": `203.0.113.${ip++ % 250}` },
      body: form
    })
  } as unknown as ActionFunctionArgs)) as
    | { data: { message?: string }; init: { status: number } }
    | { success: true; refreshToken: string; userId: string };
  return "init" in res
    ? { status: res.init.status, message: res.data.message ?? "" }
    : { status: 200, message: "", session: [res.refreshToken, res.userId] };
}

it("answers a right code with its session, counted before it was checked", async () => {
  expect(await post()).toEqual({
    status: 200,
    message: "",
    session: ["r", "u"]
  });
  expect(countedBefore).toEqual([[expect.stringContaining("a@x.com")]]);
});

it("keeps its own lockout and IP bucket, apart from the link's", async () => {
  await post();
  for (const key of await testRedis.keys("*"))
    expect(key).toMatch(/@carbon\/(lockout|ratelimit)-code/);
});

it("stops checking codes once the account's guesses run out", async () => {
  answer = wrongCode;
  const statuses: number[] = [];
  while (statuses.at(-1) !== 429 && statuses.length < 100)
    statuses.push((await post()).status);
  expect(statuses.length).toBeGreaterThan(1);
  expect(statuses.length).toBeLessThan(100);
  const checked = countedBefore.length;
  expect(checked).toBe(statuses.length - 1);

  answer = session;
  expect((await post()).status).toBe(429);
  expect(countedBefore).toHaveLength(checked);
  expect((await post("b@x.com")).status).toBe(200);
});

it("calls a wrong code wrong", async () => {
  answer = wrongCode;
  const res = await post();
  expect(res.status).toBe(400);
  expect(res.message).toMatch(/wrong/);
});

it.each([
  ["unreachable", () => Promise.reject(new TypeError("fetch failed"))],
  ["failing", failure(500, "boom")],
  ["throttling", failure(429, "slow_down")]
])(
  "asks for a retry while Auth is %s, and gives the attempt back",
  async (_, down) => {
    answer = down;
    for (let attempt = 0; attempt < 30; attempt++) {
      const res = await post();
      expect(res.status).toBe(503);
      expect(res.message).not.toMatch(/wrong/);
    }
    answer = session;
    expect((await post()).status).toBe(200);
  }
);
