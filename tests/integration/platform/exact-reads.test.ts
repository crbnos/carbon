// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Exact pages (`exactReads` on Journal Entries, `privateReads` on Timecards) check that page
// only: View on another page of the module reads no journal lines or time cards.
import { refusalOf } from "@carbon/api/service-fn.server";
import { claimsFor } from "@carbon/database/access";
import { insertCompany } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { testContext } from "@tests/helpers/test-context";
import { sql } from "kysely";
import * as accounting from "~/modules/accounting/accounting.server";
import * as people from "~/modules/people/people.server";

type Grant = [module: "Accounting" | "People", page: string];

/** An employee of a company of their own with View on `grants`, as a user
 *  context whose handles throw: a refused or gate-only call reads nothing. */
async function withGrants(db: Db, grants: readonly Grant[]) {
  const prefix = testId();
  const companyId = `${prefix}-company`;
  const groupId = `${prefix}-group`;
  const userId = `${prefix}-user`;
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values({ id: userId, email: `${prefix}@example.com` })
      .execute();
    await insertCompany(trx, { prefix, companyId, groupId });
    await trx
      .insertInto("userToCompany")
      .values({ userId, companyId, role: "employee" })
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    for (const [module, page] of grants)
      await trx
        .insertInto("permission")
        .values({
          companyId,
          userId,
          module,
          page,
          level: "View",
          createdBy: userId
        } as never)
        .execute();
  });
  const { rows } = await sql<{ claims: unknown }>`
    SELECT get_claims(${userId}, ${companyId}) AS claims
  `.execute(db);
  const claims = claimsFor(rows[0]?.claims, companyId);
  return testContext({
    actor: {
      type: "user",
      userId,
      role: claims.role,
      permissions: claims.permissions
    },
    company: { id: companyId, groupId }
  });
}

const needsJournalEntries = {
  code: "needsAccess",
  values: {
    pages: [{ page: "accounting.journalEntries", level: "View" }],
    match: "all"
  }
};

const ledgerInput = {
  accountId: "account-1",
  startDate: null,
  endDate: null,
  limit: 10,
  offset: 0
};

test("refuses journal entries to a user who holds only Payment Terms", async ({
  db
}) => {
  const ctx = await withGrants(db, [["Accounting", "accounting.paymentTerms"]]);
  const list = await accounting.getJournalEntries(ctx, { offset: 0 });
  expect(list.error?.reason).toEqual(needsJournalEntries);
  const one = await accounting.getJournalEntry(ctx, { id: "journal-1" });
  expect(one.error?.reason).toEqual(needsJournalEntries);
  expect(
    await refusalOf(ctx, accounting.getPaymentTerms.permission, { offset: 0 })
  ).toBeNull();
});

test("lets Depreciation read a run's related items", async ({ db }) => {
  const ctx = await withGrants(db, [["Accounting", "accounting.depreciation"]]);
  expect(
    await refusalOf(ctx, accounting.getPeriodRunRelatedItems.permission, {
      periodEnd: "2026-11-30",
      journalIds: []
    })
  ).toBeNull();
});

const needsTimecards = {
  code: "needsAccess",
  values: { pages: [{ page: "people.timecards", level: "View" }], match: "all" }
};

test("refuses Employees a person's entries and the clock", async ({ db }) => {
  const ctx = await withGrants(db, [["People", "people.employees"]]);
  const entries = await people.getTimeCardEntries(ctx, {
    employeeId: "employee-1"
  });
  expect(entries.error?.reason).toEqual(needsTimecards);
  const open = await people.getOpenClockEntry(ctx, {
    employeeId: "employee-1"
  });
  expect(open.error?.reason).toEqual(needsTimecards);
  const clockIn = await people.clockInPerson(ctx, {
    employeeId: "employee-1"
  });
  expect(clockIn.error?.reason).toEqual(needsTimecards);
});

test("lets Timecards read a person's entries", async ({ db }) => {
  const ctx = await withGrants(db, [["People", "people.timecards"]]);
  expect(
    await refusalOf(ctx, people.getTimeCardEntries.permission, {
      employeeId: "employee-1"
    })
  ).toBeNull();
  expect(
    await refusalOf(ctx, people.getOpenClockEntry.permission, {
      employeeId: "employee-1"
    })
  ).toBeNull();
});

test("asks Journal Entries as well for an account's ledger", async ({ db }) => {
  const chartOnly = await withGrants(db, [
    ["Accounting", "accounting.chartOfAccounts"]
  ]);
  const ledger = await accounting.getAccountLedger(chartOnly, ledgerInput);
  expect(ledger.error?.reason).toEqual(needsJournalEntries);

  const withJournals = await withGrants(db, [
    ["Accounting", "accounting.chartOfAccounts"],
    ["Accounting", "accounting.journalEntries"]
  ]);
  expect(
    await refusalOf(
      withJournals,
      accounting.getAccountLedger.permission,
      ledgerInput
    )
  ).toBeNull();
});

test("refuses a person's entries to a user who holds only Holidays", async ({
  db
}) => {
  // Timecards must not widen to every People page.
  const ctx = await withGrants(db, [["People", "people.holidays"]]);
  const entries = await people.getTimeCardEntries(ctx, {
    employeeId: "employee-1"
  });
  expect(entries.error?.category).toBe("forbidden");
  const open = await people.getOpenClockEntry(ctx, {
    employeeId: "employee-1"
  });
  expect(open.error?.category).toBe("forbidden");
});
