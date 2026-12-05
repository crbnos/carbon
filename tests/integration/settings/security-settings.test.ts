// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
import { createHash } from "node:crypto";
import { redis } from "@carbon/kv";
import { expectOk, expectRefusal } from "@carbon/testing/result";
import { keyCaller } from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, describe, vi } from "vitest";
import {
  revokeApiKey,
  updateSecuritySettings
} from "~/modules/settings/settings.server";

describe("requiring two-factor authentication", () => {
  test("emails the company's active employees when it turns on, and only then", async ({
    as,
    company
  }) => {
    const email = `${company.prefix}@acme.com`;
    await seed(company, async (trx) => {
      // No triggers: the employee type would want the groups a seed makes.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const employeeTypeId = `${company.prefix}-type`;
      await trx
        .insertInto("employeeType")
        .values({
          id: employeeTypeId,
          name: "Test",
          companyId: company.companyId
        })
        .execute();
      for (const [id, active] of [
        [`${company.prefix}-ada`, true],
        [`${company.prefix}-gone`, false]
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
          .values({ id, employeeTypeId, companyId: company.companyId, active })
          .execute();
      }
    });
    const require = async (requireMfa: boolean) => {
      const result = await updateSecuritySettings(
        as.employee({ "settings.security": "all" }),
        { requireMfa }
      );
      expectOk(result);
      return receivedEvents({ companyId: company.companyId }).map(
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

  const seedKey = async (company: Company) => {
    const id = `${company.prefix}-key`;
    const keyHash = createHash("sha256").update(id).digest("hex");
    await company.db
      .insertInto("apiKey")
      .values({
        id,
        name: "To revoke",
        companyId: company.companyId,
        createdBy: USER,
        keyHash,
        scopes: JSON.stringify({})
      })
      .execute();
    return { id, keyHash };
  };
  const keysOf = (company: Company, id: string) =>
    company.db.selectFrom("apiKey").select("id").where("id", "=", id).execute();

  // API Keys at Edit: RLS lets this caller update a key but not delete it, so
  // the key goes only because the operation deletes it as the system.
  test("deletes the company's key and drops its cached authentication, never another company's", async ({
    as,
    company,
    otherCompany
  }) => {
    const del = vi.spyOn(redis, "del").mockResolvedValue(1);
    const ctx = as.employee(
      { "settings.apiKeys": ["view", "create", "update"] },
      { caller: await keyCaller(company, { "settings.apiKeys": "Edit" }) }
    );
    const our = await seedKey(company);
    const their = await seedKey(otherCompany);

    const foreign = await revokeApiKey(ctx, { id: their.id });
    expect(expectRefusal(foreign).category).toBe("notFound");
    expect(await keysOf(otherCompany, their.id)).toEqual([{ id: their.id }]);
    expect(del).not.toHaveBeenCalled();

    const result = await revokeApiKey(ctx, { id: our.id });
    expect(expectOk(result)).toEqual({ id: our.id });
    expect(await keysOf(company, our.id)).toEqual([]);
    expect(del.mock.calls.flat().join()).toContain(our.keyHash);
  });
});
