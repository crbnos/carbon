// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testRedis } from "../../../kv/src/redis-test-fixture";
import { recordedLogs, recordLogs } from "../../../logger/src/log-test-fixture";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import { apiKeyCacheKey } from "./api-key.server";
import {
  deactivateEmployee,
  deactivateUser,
  deleteUserApiKeys,
  getPermissionCacheKey
} from "./users.server";

// What it takes from the database is in the ERP's database tests
// (deactivate-user.test.ts).

const grants = [
  { module: "Inventory", page: null, level: "Edit" },
  { module: "Sales", page: "sales.quotes", level: "None" }
];

/** The status of PostgREST's answer to the delete of the person's grants. */
let deleteStatus = 204;

beforeEach(async () => {
  recordLogs();
  await testRedis.flushall();
  deleteStatus = 204;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const table = new URL(request.url).pathname.replace("/rest/v1/", "");
      if (request.method !== "GET") {
        const status = table === "permission" ? deleteStatus : 204;
        return status === 204
          ? new Response(null, { status })
          : Response.json({ message: "refused" }, { status });
      }
      return Response.json(
        table === "permission"
          ? grants
          : table === "userPermission"
            ? { permissions: {} }
            : []
      );
    }
  );
});

afterEach(() => vi.unstubAllGlobals());

const deactivate = () =>
  deactivateEmployee(
    getCarbonServiceRole(),
    "usr_1",
    "cmp_1",
    "usr_admin",
    "203.0.113.7"
  );
const auditEvents = () =>
  recordedLogs().filter((record) => "authEvent" in record.properties);

describe("deactivateEmployee", () => {
  it("records the person's grants it deletes in the audit event", async () => {
    await deactivate();
    expect(auditEvents().map((record) => record.properties)).toEqual([
      {
        authEvent: "role_changed",
        outcome: "success",
        actor: "usr_admin",
        targetUserId: "usr_1",
        companyId: "cmp_1",
        ip: "203.0.113.7",
        beforeRole: "employee",
        afterRole: null,
        reason: "deactivate",
        before: grants,
        after: [],
        revoked: grants
      }
    ]);
  });

  // requirePermissions reads this cache before the database for an hour.
  it("clears the cached claims, in every company", async () => {
    await testRedis.hset(getPermissionCacheKey("usr_1"), "cmp_1", "{}");
    await testRedis.hset(getPermissionCacheKey("usr_2"), "cmp_1", "{}");
    await deactivate();
    expect(await testRedis.keys("*")).toEqual([getPermissionCacheKey("usr_2")]);
  });

  it("reports a write that failed, and audits nothing", async () => {
    deleteStatus = 500;
    expect((await deactivate()).success).toBe(false);
    expect(auditEvents()).toEqual([]);
  });
});

describe("deleteUserApiKeys", () => {
  /** The non-GET requests the client sent, as `METHOD table`. */
  let writes: string[];

  const answerApiKeys = (read: () => Response) => {
    writes = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const table = new URL(request.url).pathname.replace("/rest/v1/", "");
        if (request.method !== "GET") {
          writes.push(`${request.method} ${table}`);
          return new Response(null, { status: 204 });
        }
        if (table === "apiKey") return read();
        // A member, so a deactivation that went ahead would write.
        if (table === "userToCompany")
          return Response.json({ role: "employee" });
        return Response.json(
          table === "userPermission" ? { permissions: {} } : []
        );
      }
    );
  };

  it("deletes the person's keys and drops their cached lookups, so they stop at once", async () => {
    answerApiKeys(() =>
      Response.json([
        { id: "key_1", keyHash: "hash_1" },
        { id: "key_2", keyHash: "hash_2" }
      ])
    );
    await testRedis.set(apiKeyCacheKey("hash_1"), "{}");
    await testRedis.set(apiKeyCacheKey("hash_2"), "{}");

    const result = await deleteUserApiKeys(
      getCarbonServiceRole(),
      "usr_1",
      "cmp_1"
    );

    expect(result.success).toBe(true);
    expect(writes).toEqual(["DELETE apiKey"]);
    expect(await testRedis.keys("*")).toEqual([]);
  });

  it("deletes nothing when the keys cannot be read", async () => {
    answerApiKeys(() => Response.json({ message: "refused" }, { status: 500 }));

    const result = await deleteUserApiKeys(
      getCarbonServiceRole(),
      "usr_1",
      "cmp_1"
    );

    expect(result.success).toBe(false);
    expect(writes).toEqual([]);
  });

  // After the membership is gone a retry takes the "already deactivated"
  // branch and never reaches the keys, which would keep working.
  it("leaves the membership when the key cleanup fails, so a retry runs it all again", async () => {
    answerApiKeys(() => Response.json({ message: "refused" }, { status: 500 }));

    const result = await deactivateUser(
      getCarbonServiceRole(),
      "usr_1",
      "cmp_1"
    );

    expect(result.success).toBe(false);
    expect(writes).toEqual([]);
  });
});
