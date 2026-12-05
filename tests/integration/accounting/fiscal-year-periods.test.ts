// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Generate Fiscal Year for an API key that may create accounting periods and
// do nothing else, where the fiscal year's start month is kept.

import { createHash } from "node:crypto";
import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectOk, expectRefusal } from "@carbon/testing/result";
import { insertCompany, seed } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { getTestApiKeyClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { createFiscalYearPeriods } from "~/modules/accounting/accounting.server";

const USER = "system";

async function createCompany(db: Db, startMonth: "July" | null) {
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const groupId = `${prefix}-group`;
  await seed({ db }, async (trx) => {
    await insertCompany(trx, {
      prefix,
      companyId,
      groupId
    });
    if (startMonth) {
      await trx
        .insertInto("fiscalYearSettings")
        .values({ companyId, startMonth, updatedBy: USER })
        .execute();
    }
  });
  // An API key whose one grant is Create on Accounting Periods.
  const rawKey = `crbn_fiscal_${crypto.randomUUID()}`;
  const key = await db
    .insertInto("apiKey")
    .values({
      name: "Accounting Periods only",
      companyId,
      createdBy: USER,
      keyHash: createHash("sha256").update(rawKey).digest("hex"),
      scopes: JSON.stringify({})
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("permission")
    .values({
      companyId,
      apiKeyId: key.id,
      module: "Accounting",
      page: "accounting.accountingPeriods",
      level: "Create",
      createdBy: USER
    } as never)
    .execute();
  return {
    db,
    companyId,
    groupId,
    caller: getTestApiKeyClient(rawKey),
    async periods() {
      return db
        .selectFrom("accountingPeriod")
        .select([
          sql<string>`"startDate"::text`.as("startDate"),
          sql<string>`"endDate"::text`.as("endDate")
        ])
        .where("companyId", "=", companyId)
        .orderBy("startDate")
        .execute();
    }
  };
}

function contextOf(
  f: Awaited<ReturnType<typeof createCompany>>,
  system: unknown
) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: f.companyId, groupId: f.groupId },
    caller: f.caller as never,
    system: () => system as never,
    pg: () => f.db as never,
    kv: () => {
      throw new Error("No kv in a database test");
    }
  });
}

test("a fiscal year starts in the settings' month for a key on Accounting Periods alone", async ({
  client,
  db
}) => {
  const f = await createCompany(db, "July");
  const created = await createFiscalYearPeriods(contextOf(f, client), {
    fiscalYear: 2027
  });
  expectOk(created);
  expect(created.unwrap()!.ids).toHaveLength(12);
  const periods = await f.periods();
  expect([periods[0], periods.at(-1)]).toEqual([
    { startDate: "2026-07-01", endDate: "2026-07-31" },
    { startDate: "2027-06-01", endDate: "2027-06-30" }
  ]);
});

test("a fiscal year starts in January for a company with no fiscal year settings", async ({
  client,
  db
}) => {
  const f = await createCompany(db, null);
  const created = await createFiscalYearPeriods(contextOf(f, client), {
    fiscalYear: 2027
  });
  expectOk(created);
  const periods = await f.periods();
  expect([periods[0], periods.at(-1)]).toEqual([
    { startDate: "2027-01-01", endDate: "2027-01-31" },
    { startDate: "2027-12-01", endDate: "2027-12-31" }
  ]);
});

// The dialog showed April 2026 – March 2027; the settings moved the start to
// July before Generate, so the periods would have run July – June.
test("refuses a fiscal year shown from another start month, and creates no period", async ({
  client,
  db
}) => {
  const f = await createCompany(db, "July");
  const refused = await createFiscalYearPeriods(contextOf(f, client), {
    fiscalYear: 2027,
    startMonth: 4
  });
  expect(expectRefusal(refused).category).toBe("rule");
  expect(await f.periods()).toEqual([]);

  const created = await createFiscalYearPeriods(contextOf(f, client), {
    fiscalYear: 2027,
    startMonth: 7
  });
  expectOk(created);
  expect(created.unwrap()!.ids).toHaveLength(12);
});
