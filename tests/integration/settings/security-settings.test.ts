// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
import { createHash } from "node:crypto";
import { Permissions } from "@carbon/database/access";
import { redis } from "@carbon/kv";
import { keyCaller } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, describe, vi } from "vitest";
import {
  getUsageReportSettings,
  revokeApiKey,
  updateSecuritySettings,
  updateUsageReportNames
} from "~/modules/settings/settings.server";
import { getUsageReportSettings as readUsageReportSettings } from "~/modules/settings/settings.service";

describe("requiring two-factor authentication", () => {
  test("emails the company's active employees when it turns on, and only then", async ({
    as,
    company
  }) => {
    const email = `${company.prefix}@acme.com`;
    await seedBatch(company, async (trx) => {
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
      expect(result).toBeOk();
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
      { caller: await keyCaller(company, Permissions.Settings.ApiKeys.Edit) }
    );
    const our = await seedKey(company);
    const their = await seedKey(otherCompany);

    const foreign = await revokeApiKey(ctx, { id: their.id });
    expect(foreign).toBeRefused({ category: "notFound" });
    expect(await keysOf(otherCompany, their.id)).toEqual([{ id: their.id }]);
    expect(del).not.toHaveBeenCalled();

    const result = await revokeApiKey(ctx, { id: our.id });
    expect(result).toBeOk({ id: our.id });
    expect(await keysOf(company, our.id)).toEqual([]);
    expect(del.mock.calls.flat().join()).toContain(our.keyHash);
  });
});

describe("including names in usage reports", () => {
  const stored = (company: Company) =>
    company.db
      .selectFrom("company")
      .select(["usageReportLevel", "usageReportLevelBy"])
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow();

  test("switches names on and off, and stamps who did it", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.security": ["view", "update"] });
    expect((await stored(company)).usageReportLevel).toBe("anonymous");
    // An instance ships dormant, and the page shows no card for it.
    expect(await getUsageReportSettings(ctx, {})).toBeOk({
      instanceReports: false,
      instanceNames: false,
      companyReports: true,
      includeNames: false
    });

    expect(await updateUsageReportNames(ctx, { includeNames: true })).toBeOk({
      includeNames: true
    });
    expect(await stored(company)).toEqual({
      usageReportLevel: "on",
      usageReportLevelBy: ctx.auditUserId
    });
    expect(await getUsageReportSettings(ctx, {})).toBeOk(
      expect.objectContaining({ companyReports: true, includeNames: true })
    );

    expect(await updateUsageReportNames(ctx, { includeNames: false })).toBeOk({
      includeNames: false
    });
    expect((await stored(company)).usageReportLevel).toBe("anonymous");
  });

  test("says when the instance sends reports without names", async ({
    company
  }) => {
    await company.db
      .updateTable("company")
      .set({ usageReportLevel: "on" })
      .where("id", "=", company.companyId)
      .execute();
    // The instance's level is every company's: set and read in one
    // transaction, and rolled back.
    const atLevel = async (level: string) => {
      const trx = await company.db.startTransaction().execute();
      try {
        await sql`UPDATE telemetry.instance SET "level" = ${level}`.execute(
          trx
        );
        return await readUsageReportSettings(trx, company.companyId);
      } finally {
        await trx.rollback().execute();
      }
    };
    expect(await atLevel("anonymous")).toEqual({
      instanceReports: true,
      instanceNames: false,
      companyReports: true,
      includeNames: true
    });
    expect(await atLevel("on")).toEqual(
      expect.objectContaining({ instanceReports: true, instanceNames: true })
    );
  });

  test("never switches a company's reports back on", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.security": ["view", "update"] });
    await company.db
      .updateTable("company")
      .set({ usageReportLevel: "off" })
      .where("id", "=", company.companyId)
      .execute();

    for (const includeNames of [true, false]) {
      expect(await updateUsageReportNames(ctx, { includeNames })).toBeRefused({
        category: "conflict"
      });
    }
    expect((await stored(company)).usageReportLevel).toBe("off");
    expect(await getUsageReportSettings(ctx, {})).toBeOk(
      expect.objectContaining({ companyReports: false, includeNames: false })
    );
  });

  test("a sandbox company's reports do not go out, and it cannot add names", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.security": ["view", "update"] });
    await company.db
      .updateTable("company")
      .set({ isSandbox: true })
      .where("id", "=", company.companyId)
      .execute();
    expect(await getUsageReportSettings(ctx, {})).toBeOk(
      expect.objectContaining({ companyReports: false })
    );
    expect(
      await updateUsageReportNames(ctx, { includeNames: true })
    ).toBeRefused({ category: "conflict" });
    expect((await stored(company)).usageReportLevel).toBe("anonymous");
  });

  test("needs Edit on Security", async ({ as, company }) => {
    expect(
      await updateUsageReportNames(
        as.employee({ "settings.security": ["view"] }),
        {
          includeNames: true
        }
      )
    ).toBeRefused({ category: "forbidden" });
    expect((await stored(company)).usageReportLevel).toBe("anonymous");
  });
});
