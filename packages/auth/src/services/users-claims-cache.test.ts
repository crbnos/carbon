// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { REGISTRY_HASH } from "@carbon/database/access";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import {
  clearClaims,
  flushAllClaims,
  getPermissionCacheKey,
  getUserClaims
} from "./users.server";

// The database's answer to get_claims, by company, and the reads it served.
const answers: Record<string, unknown> = {};
let reads: string[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const viewsParts = {
  role: "employee",
  admin: false,
  grants: [{ subject: "role", module: "Parts", page: null, level: "View" }],
  portal: {}
};
const editsSales = {
  ...viewsParts,
  grants: [{ subject: "role", module: "Sales", page: null, level: "Edit" }]
};

const keyOf = (userId: string) => `permissions:${REGISTRY_HASH}:${userId}`;

beforeEach(async () => {
  setRedisReachable(true);
  await testRedis.flushall();
  reads = [];
  answers.c1 = viewsParts;
  answers.c2 = editsSales;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.endsWith("/rest/v1/rpc/get_claims"))
        return json({}, 404);
      const { company } = (await request.json()) as { company: string };
      reads.push(company);
      return json(answers[company]);
    }
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("getUserClaims", () => {
  it("reads the database once, then answers from the cache", async () => {
    const first = await getUserClaims("u1", "c1");
    expect(first.role).toBe("employee");
    expect(first.permissions["parts.parts"]).toEqual({
      view: ["c1"],
      create: [],
      update: [],
      delete: []
    });
    expect(await getUserClaims("u1", "c1")).toEqual(first);
    expect(reads).toEqual(["c1"]);
  });

  it("never answers one company or user with another's claims", async () => {
    await getUserClaims("u1", "c1");

    const inC2 = await getUserClaims("u1", "c2");
    expect(inC2.permissions["sales.quotes"]?.update).toEqual(["c2"]);
    expect(inC2.permissions["parts.parts"]?.view).toEqual([]);

    answers.c1 = editsSales;
    const other = await getUserClaims("u2", "c1");
    expect(other.permissions["parts.parts"]?.view).toEqual([]);
  });

  it("reads the database again once an hour has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await getUserClaims("u1", "c1");
    answers.c1 = editsSales;

    vi.advanceTimersByTime(3599_000);
    expect(
      (await getUserClaims("u1", "c1")).permissions["parts.parts"]?.view
    ).toEqual(["c1"]);

    vi.advanceTimersByTime(1_000);
    expect(
      (await getUserClaims("u1", "c1")).permissions["parts.parts"]?.view
    ).toEqual([]);
  });

  it("reads the database when the cached entry cannot be parsed", async () => {
    await testRedis.hset(keyOf("u1"), "c1", "{not json");
    const claims = await getUserClaims("u1", "c1");
    expect(claims.permissions["parts.parts"]?.view).toEqual(["c1"]);
    expect(reads).toEqual(["c1"]);
  });

  it("answers no claims when the database cannot be read", async () => {
    answers.c1 = null;
    await expect(getUserClaims("u1", "c1")).rejects.toThrow(
      "Failed to get claims"
    );
    expect(await testRedis.exists(keyOf("u1"))).toBe(0);
  });

  // A database that has not run the permission migrations answers in the old
  // shape. Read it, but never cache it: the cache would outlive the migration.
  it("reads the old shape as module grants and does not cache it", async () => {
    answers.c1 = {
      role: "employee",
      inventory_view: ["c1"],
      inventory_update: ["c1"],
      sales_view: ["c2"]
    };
    const claims = await getUserClaims("u1", "c1");
    // View and update round up to Edit, as the conversion migration does.
    expect(claims.permissions["inventory.receipts"]).toEqual({
      view: ["c1"],
      create: ["c1"],
      update: ["c1"],
      delete: []
    });
    expect(claims.permissions["sales.quotes"]?.view).toEqual([]);
    expect(await testRedis.exists(keyOf("u1"))).toBe(0);
  });
});

describe("getPermissionCacheKey", () => {
  // Pods still running the old code read entries written in the old shape:
  // a change to these fields needs a new key, so the old shape is never read.
  it("caches only the fields every reader of an entry expects", async () => {
    await getUserClaims("u1", "c1");
    const cached = await testRedis.hget(getPermissionCacheKey("u1"), "c1");
    expect(Object.keys(JSON.parse(cached ?? "{}")).sort()).toEqual([
      "permissions",
      "role"
    ]);
  });
});

describe("clearClaims", () => {
  it("drops every named user's claims, in every company, and no one else's", async () => {
    const users = Array.from({ length: 1201 }, (_, i) => `user-${i}`);
    for (const user of [...users, "bystander"]) {
      await testRedis.hset(keyOf(user), "c1", "{}", "c2", "{}");
    }

    await clearClaims(users);

    expect(await testRedis.keys("*")).toEqual([keyOf("bystander")]);
  });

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
  it("drops every user's claims under every registry hash, and no other key", async () => {
    const users = Array.from({ length: 2501 }, (_, i) => `user-${i}`);
    for (const user of users) {
      await testRedis.hset(keyOf(user), "c1", "{}");
    }
    await testRedis.hset("permissions:old-registry-hash:u1", "c1", "{}");
    await testRedis.set("flags:scope", "{}");
    await testRedis.set("claims-not-permissions:u1", "{}");

    expect(await flushAllClaims()).toBe(users.length + 1);

    expect((await testRedis.keys("*")).sort()).toEqual([
      "claims-not-permissions:u1",
      "flags:scope"
    ]);
  });

  it("is a no-op the second time", async () => {
    await testRedis.hset(keyOf("u1"), "c1", "{}");
    await flushAllClaims();
    expect(await flushAllClaims()).toBe(0);
  });

  it("throws when Redis does not answer, so the job retries", async () => {
    await testRedis.hset(keyOf("u1"), "c1", "{}");
    setRedisReachable(false);
    await expect(flushAllClaims()).rejects.toThrow("Redis did not answer");
  });
});
