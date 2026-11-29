// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Runs against the local database and PostgREST; skipped without them.

import { createHash } from "node:crypto";
import { redis } from "@carbon/kv";
import { sql } from "kysely";
import { afterEach, describe, expect, vi } from "vitest";
import {
  revokeApiKey,
  updateSecuritySettings
} from "~/modules/settings/settings.server";
import { receivedEvents } from "../inngest-receiver";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { keyCaller, twoCompanyTest } from "./two-companies";

describe("requiring two-factor authentication", () => {
  twoCompanyTest("emails the company's active employees when it turns on, and only then", async ({ ours, as }) => {
    const email = `${ours.prefix}@acme.com`;
    await seed(ours, async (trx) => {
      // No triggers: the employee type would want the groups a seed makes.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const employeeTypeId = `${ours.prefix}-type`;
      await trx
        .insertInto("employeeType")
        .values({ id: employeeTypeId, name: "Test", companyId: ours.companyId })
        .execute();
      for (const [id, active] of [
        [`${ours.prefix}-ada`, true],
        [`${ours.prefix}-gone`, false]
      ] as const) {
        await trx
          .insertInto("user")
          .values({
            id,
            email: active ? email : `gone-${email}`,
            firstName: "Ada",
            lastName: "Test"
          })
          .execute();
        await trx
          .insertInto("employee")
          .values({ id, employeeTypeId, companyId: ours.companyId, active })
          .execute();
      }
    });
    const require = async (requireMfa: boolean) => {
      const result = await updateSecuritySettings(
        as.employee({ "settings.security": "all" }),
        { requireMfa }
      );
      expect(result.error).toBeNull();
      return (await receivedEvents({ companyId: ours.companyId })).map(
        ({ data }) => data.to
      );
    };

    expect(await require(false)).toEqual([]);
    expect(await require(true)).toEqual([[email]]);
    expect(await require(true)).toEqual([[email]]);
  });
});

describe("revoking an API key", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const seedKey = async (f: Fixture) => {
    const id = `${f.prefix}-key`;
    const keyHash = createHash("sha256").update(id).digest("hex");
    await f.db
      .insertInto("apiKey")
      .values({
        id,
        name: "To revoke",
        companyId: f.companyId,
        createdBy: USER,
        keyHash,
        scopes: JSON.stringify({})
      })
      .execute();
    return { id, keyHash };
  };
  const keysOf = (f: Fixture, id: string) =>
    f.db.selectFrom("apiKey").select("id").where("id", "=", id).execute();

  // API Keys at Edit: RLS lets this caller update a key but not delete it, so
  // the key goes only because the operation deletes it as the system.
  twoCompanyTest("deletes the company's key and drops its cached authentication, never another company's", async ({ ours, theirs, as }) => {
    const del = vi.spyOn(redis, "del").mockResolvedValue(1);
    const ctx = as.employee(
      { "settings.apiKeys": ["view", "create", "update"] },
      { caller: await keyCaller(ours, { "settings.apiKeys": "Edit" }) }
    );
    const our = await seedKey(ours);
    const their = await seedKey(theirs);

    const foreign = await revokeApiKey(ctx, { id: their.id });
    expect(foreign.error?.category).toBe("notFound");
    expect(await keysOf(theirs, their.id)).toEqual([{ id: their.id }]);
    expect(del).not.toHaveBeenCalled();

    const result = await revokeApiKey(ctx, { id: our.id });
    expect(result).toEqual({ data: { id: our.id }, error: null });
    expect(await keysOf(ours, our.id)).toEqual([]);
    expect(del.mock.calls.flat().join()).toContain(our.keyHash);
  });
});
