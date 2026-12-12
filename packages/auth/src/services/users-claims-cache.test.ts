// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { REGISTRY_HASH } from "@carbon/database/access";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setRedisReachable,
  testRedis
} from "../../../kv/src/redis-test-fixture";
import { clearClaims, getUserClaims } from "./users.server";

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
  it("never answers one company or user with another's claims", async () => {
    await getUserClaims("u1", "c1");

    const inC2 = await getUserClaims("u1", "c2");
    expect(inC2.permissions["sales.quotes"]?.update).toEqual(["c2"]);
    expect(inC2.permissions["parts.parts"]?.view).toEqual([]);

    answers.c1 = editsSales;
    const other = await getUserClaims("u2", "c1");
    expect(other.permissions["parts.parts"]?.view).toEqual([]);
  });

  // A database that has not run the permission migrations answers in the old
  // shape. Read it, but never cache it: the cache would outlive the migration.
});

describe("clearClaims", () => {
  it("drops nothing for no users", async () => {
    await testRedis.hset(keyOf("bystander"), "c1", "{}");
    await clearClaims([]);
    expect(await testRedis.keys("*")).toEqual([keyOf("bystander")]);
  });
});
