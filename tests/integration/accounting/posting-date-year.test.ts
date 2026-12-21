// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A date field keeps a year typed with two digits: 12/16/25 is 0025-12-16.
// Posted there, an entry is in the balance sheets from 1900 on and its period
// blocks every later close.

import {
  type Company,
  seedBatch,
  stampCutover,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createReimbursement } from "@tests/helpers/reimbursement";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  closePeriod,
  createIntercompanyTransaction,
  lockPeriod,
  postJournalEntry,
  reverseJournalEntry,
  saveJournalEntry
} from "~/modules/accounting/accounting.server";
import { postReimbursementTransaction } from "~/modules/accounting/accounting.service";

const ACCOUNTING = { accounting: "all" } as const;
const YEAR_25 = "0025-12-16";
const REFUSAL =
  "The year 25 is before 1900. Check the date and enter all four digits of the year.";

/** A balanced manual entry: Dr bank 100 / Cr sales 100. With `period`, the
 *  month of the year 25 has its Open period, as an entry posted there left it. */
async function journalEntry(
  company: Company,
  options: { status: "Draft" | "Posted"; postingDate: string; period?: boolean }
) {
  const { prefix, companyId, account } = company;
  await stampCutover(company);
  const journalId = `${prefix}-je`;
  const periodId = options.period ? `${prefix}-period-25` : null;
  await seedBatch(company, async (trx) => {
    if (periodId) {
      await trx
        .insertInto("accountingPeriod")
        .values({
          id: periodId,
          startDate: "0025-12-01",
          endDate: "0025-12-31",
          fiscalYear: 25,
          periodNumber: 12,
          status: "Inactive",
          closeStatus: "Open",
          companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("journal")
      .values({
        id: journalId,
        journalEntryId: `${prefix}-JE-1`,
        companyId,
        postingDate: options.postingDate,
        accountingPeriodId: options.status === "Posted" ? periodId : null,
        sourceType: "Manual",
        status: options.status,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("journalLine")
      .values(
        (["bank", "sales"] as const).map((name) => ({
          journalId,
          companyId,
          accountId: account(name),
          amount: 100,
          journalLineReference: `${prefix}-${name}`
        }))
      )
      .execute();
  });
  return journalId;
}

const journalsOf = (f: { db: Db; companyId: string }) =>
  f.db
    .selectFrom("journal")
    .select(["status", sql<string>`"postingDate"::text`.as("postingDate")])
    .where("companyId", "=", f.companyId)
    .orderBy("status")
    .orderBy("postingDate")
    .execute();

const periodsBefore1900 = async (f: { db: Db; companyId: string }) =>
  (
    await f.db
      .selectFrom("accountingPeriod")
      .select(sql<string>`"startDate"::text`.as("startDate"))
      .where("companyId", "=", f.companyId)
      .where("startDate", "<", "1900-01-01")
      .execute()
  ).map((period) => period.startDate);

test.for([["saving"], ["saving and posting"]] as const)(
  "%s a journal entry dated in the year 25 is refused and keeps its date",
  async ([how], { company, as }) => {
    const journalEntryId = await journalEntry(company, {
      status: "Draft",
      postingDate: company.today
    });

    const saved = await saveJournalEntry(as.employee(ACCOUNTING), {
      journalEntryId,
      postingDate: YEAR_25,
      lines: [
        { accountId: company.account("bank"), debit: 100, credit: 0 },
        { accountId: company.account("sales"), debit: 0, credit: 100 }
      ],
      post: how === "saving and posting"
    });

    expect(saved).toBeRefused({ category: "rule", message: REFUSAL });
    expect(await journalsOf(company)).toEqual([
      { status: "Draft", postingDate: company.today }
    ]);
    expect(await periodsBefore1900(company)).toEqual([]);
  }
);

test("a Draft already dated in the year 25 does not post, even when that month has an Open period", async ({
  company,
  as
}) => {
  const id = await journalEntry(company, {
    status: "Draft",
    postingDate: YEAR_25,
    period: true
  });

  const posted = await postJournalEntry(as.employee(ACCOUNTING), { id });

  expect(posted).toBeRefused({ category: "rule", message: REFUSAL });
  expect(await journalsOf(company)).toEqual([
    { status: "Draft", postingDate: YEAR_25 }
  ]);
});

test("an entry posted in the year 25 can be reversed on its own date", async ({
  company,
  as
}) => {
  const id = await journalEntry(company, {
    status: "Posted",
    postingDate: YEAR_25,
    period: true
  });

  const reversed = await reverseJournalEntry(as.employee(ACCOUNTING), {
    id,
    data: { postingDate: YEAR_25 }
  });

  expect(reversed).toBeOk();
  expect(await journalsOf(company)).toEqual([
    { status: "Posted", postingDate: YEAR_25 },
    { status: "Reversed", postingDate: YEAR_25 }
  ]);
});

// The docs' way out: reverse on the entry's own date, then close its period.
test("after a reversal on its own date, the period in the year 25 locks and closes", async ({
  company,
  as
}) => {
  const id = await journalEntry(company, {
    status: "Posted",
    postingDate: YEAR_25,
    period: true
  });
  const employee = as.employee(ACCOUNTING);
  const periodId = `${company.prefix}-period-25`;

  expect(
    await reverseJournalEntry(employee, { id, data: { postingDate: YEAR_25 } })
  ).toBeOk();
  expect(await lockPeriod(employee, { periodId })).toBeOk();
  expect(await closePeriod(employee, { periodId })).toBeOk();

  expect(
    await company.db
      .selectFrom("accountingPeriod")
      .select("closeStatus")
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([{ closeStatus: "Closed" }]);
});

test("a reversal does not open another period before 1900", async ({
  company,
  as
}) => {
  const id = await journalEntry(company, {
    status: "Posted",
    postingDate: YEAR_25,
    period: true
  });

  const reversed = await reverseJournalEntry(as.employee(ACCOUNTING), {
    id,
    data: { postingDate: "0026-01-31" }
  });

  expect(reversed).toBeRefused({
    category: "rule",
    message:
      "The year 26 is before 1900. Check the date and enter all four digits of the year."
  });
  expect(await periodsBefore1900(company)).toEqual(["0025-12-01"]);
});

test("a reimbursement dated in the year 25 does not post and opens no period", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("reimbursement")
    .set({ reimbursementDate: YEAR_25, postingDate: null })
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .execute();

  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toMatchObject({ category: "validation", message: REFUSAL });

  expect(await journalsOf(reimbursement)).toEqual([]);
  expect(await periodsBefore1900(reimbursement)).toEqual([]);
});

test("an intercompany transaction dated in the year 25 is refused and books no journal", async ({
  company,
  otherCompany,
  as
}) => {
  const created = await createIntercompanyTransaction(as.employee(ACCOUNTING), {
    sourceCompanyId: company.companyId,
    targetCompanyId: otherCompany.companyId,
    amount: 100,
    currencyCode: "USD",
    description: "Shared rent",
    debitAccountId: company.account("bank"),
    creditAccountId: company.account("sales"),
    postingDate: YEAR_25
  });

  expect(created).toBeRefused({ category: "rule", message: REFUSAL });
  expect(await journalsOf(company)).toEqual([]);
});
