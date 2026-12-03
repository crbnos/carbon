// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { type Company, seed, stampCutover, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  copyJournalEntry,
  reverseJournalEntry as reverseJournalEntryOperation
} from "~/modules/accounting/accounting.server";
import { reverseJournalEntry } from "~/modules/accounting/accounting.service";

const ACCOUNTING = { accounting: "all" } as const;

/** A Posted manual journal: Dr bank 100 / Cr sales 100, the bank line tagged
 *  with a Cost Center dimension, dated on the cutover unless `postingDate`
 *  says otherwise. `zeroLine` adds a line with no amount. */
async function postedJournal(
  company: Company,
  options: { postingDate?: string; zeroLine?: boolean; updatedAt?: string } = {}
) {
  const { prefix, companyId, groupId, account } = company;
  const periodId = await stampCutover(company);
  const journalId = `${prefix}-je`;
  const dimensionId = `${prefix}-dimension`;
  const costCenterId = `${prefix}-cost-center`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("dimension")
      .values({
        id: dimensionId,
        name: "Cost Center",
        entityType: "CostCenter",
        companyGroupId: groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("costCenter")
      .values({ id: costCenterId, name: "Shop", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("journal")
      .values({
        id: journalId,
        journalEntryId: `${prefix}-JE-1`,
        companyId,
        description: "Monthly accrual",
        postingDate: options.postingDate ?? company.cutoverDate,
        accountingPeriodId: periodId,
        sourceType: "Manual",
        status: "Posted",
        createdBy: USER,
        updatedAt: options.updatedAt
      })
      .execute();
    await trx
      .insertInto("journalLine")
      .values([
        {
          id: `${prefix}-line-bank`,
          journalId,
          companyId,
          accountId: account("bank"),
          description: "Bank",
          amount: 100,
          documentType: "Receipt",
          documentId: `${prefix}-receipt`,
          journalLineReference: `${prefix}-ref-bank`
        },
        {
          id: `${prefix}-line-sales`,
          journalId,
          companyId,
          accountId: account("sales"),
          description: "Sales",
          amount: 100,
          journalLineReference: `${prefix}-ref-sales`
        },
        ...(options.zeroLine
          ? [
              {
                id: `${prefix}-line-zero`,
                journalId,
                companyId,
                accountId: account("supplies"),
                description: "Nothing",
                amount: 0,
                journalLineReference: `${prefix}-ref-zero`
              }
            ]
          : [])
      ])
      .execute();
    await trx
      .insertInto("journalLineDimension")
      .values({
        journalLineId: `${prefix}-line-bank`,
        dimensionId,
        valueId: costCenterId,
        companyId
      })
      .execute();
  });
  return { journalId, dimensionId, costCenterId };
}

const linesOf = async (company: Company, journalId: string) =>
  (
    await company.db
      .selectFrom("journalLine")
      .leftJoin(
        "journalLineDimension",
        "journalLineDimension.journalLineId",
        "journalLine.id"
      )
      .select([
        "journalLine.accountId",
        "journalLine.amount",
        "journalLine.documentId",
        "journalLineDimension.valueId"
      ])
      .where("journalLine.journalId", "=", journalId)
      .orderBy("journalLine.accountId")
      .execute()
  ).map((line) => ({ ...line, amount: Number(line.amount) }));

const journalOf = (company: Company, id: string) =>
  company.db
    .selectFrom("journal")
    .select(["status", "postingDate", "description", "sourceType"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const reversalsOf = (company: Company, journalId: string) =>
  company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("reversalOfId", "=", journalId)
    .execute();

/** Mid next month: later than any date in the current month. */
const nextMonth = (company: Company) =>
  parseDate(company.periodEnd).add({ days: 15 }).toString();

test("Reverse Entry posts on the date given and keeps each line's dimensions", async ({
  company,
  client
}) => {
  const { journalId, costCenterId } = await postedJournal(company);

  const reversed = await reverseJournalEntry(client, company.db, journalId, {
    postingDate: company.periodEnd,
    companyId: company.companyId,
    userId: USER
  });
  expect(reversed.error).toBeNull();

  expect(await journalOf(company, reversed.data!.id)).toMatchObject({
    status: "Posted",
    postingDate: company.periodEnd,
    sourceType: "Manual"
  });
  expect((await journalOf(company, journalId)).status).toBe("Reversed");
  expect(await linesOf(company, reversed.data!.id)).toEqual([
    {
      accountId: company.account("bank"),
      amount: -100,
      documentId: `${company.prefix}-receipt`,
      valueId: costCenterId
    },
    {
      accountId: company.account("sales"),
      amount: -100,
      documentId: null,
      valueId: null
    }
  ]);
});

test.for([
  [
    "before the entry's posting date",
    (c: Company) => `${Number(c.cutoverDate.slice(0, 4)) - 1}-12-31`
  ],
  ["after the end of the current month", (c: Company) => nextMonth(c)],
  ["that does not exist", () => "2026-02-30"]
] as const)(
  "Reverse Entry refuses a date %s and writes nothing",
  async ([, date], { company, client }) => {
    const { journalId } = await postedJournal(company);

    const reversed = await reverseJournalEntry(client, company.db, journalId, {
      postingDate: date(company),
      companyId: company.companyId,
      userId: USER
    });
    expect(reversed.data).toBeNull();
    expect((await journalOf(company, journalId)).status).toBe("Posted");
    expect(await reversalsOf(company, journalId)).toEqual([]);
  }
);

test("Reverse Entry with no date refuses an entry dated after today", async ({
  company,
  client
}) => {
  const { journalId } = await postedJournal(company, {
    postingDate: nextMonth(company)
  });

  const reversed = await reverseJournalEntry(client, company.db, journalId, {
    companyId: company.companyId,
    userId: USER
  });
  expect(reversed.data).toBeNull();
  expect((await journalOf(company, journalId)).status).toBe("Posted");
});

test("Reverse Entry refuses a journal that is already Reversed and writes no second reversal", async ({
  company,
  client
}) => {
  const { journalId } = await postedJournal(company);
  const reverse = () =>
    reverseJournalEntry(client, company.db, journalId, {
      companyId: company.companyId,
      userId: USER
    });

  expect((await reverse()).error).toBeNull();
  expect((await reverse()).data).toBeNull();
  expect(await reversalsOf(company, journalId)).toHaveLength(1);
});

test("the reverse operation needs Edit on journal entries and shows the rule's refusal", async ({
  company,
  as
}) => {
  const { journalId } = await postedJournal(company);
  const reverse = (
    held: Parameters<typeof as.employee>[0],
    postingDate?: string
  ) =>
    reverseJournalEntryOperation(as.employee(held), {
      id: journalId,
      data: { postingDate }
    });

  const creator = await reverse({
    "accounting.journalEntries": ["view", "create"]
  });
  expect(creator.error).toMatchObject({ category: "forbidden" });

  const tooLate = await reverse(ACCOUNTING, nextMonth(company));
  expect(tooLate.error).toMatchObject({ category: "rule" });
  expect(await reversalsOf(company, journalId)).toEqual([]);

  const editor = await reverse({
    "accounting.journalEntries": ["view", "create", "update"]
  });
  expect(editor.error).toBeNull();
  expect(await reversalsOf(company, journalId)).toHaveLength(1);
});

test("Copy Entry makes a Draft with the lines and dimensions, without document keys or zero lines", async ({
  company,
  as
}) => {
  const { journalId, costCenterId } = await postedJournal(company, {
    zeroLine: true
  });

  const copied = await copyJournalEntry(as.employee(ACCOUNTING), {
    id: journalId
  });
  expect(copied.error).toBeNull();
  expect(copied.data!.copiedFrom).toBe(`${company.prefix}-JE-1`);

  expect(await journalOf(company, copied.data!.id)).toMatchObject({
    status: "Draft",
    description: "Monthly accrual",
    sourceType: "Manual"
  });
  expect(await linesOf(company, copied.data!.id)).toEqual([
    {
      accountId: company.account("bank"),
      amount: 100,
      documentId: null,
      valueId: costCenterId
    },
    {
      accountId: company.account("sales"),
      amount: 100,
      documentId: null,
      valueId: null
    }
  ]);
  expect((await journalOf(company, journalId)).status).toBe("Posted");
});

test("Copy Entry refuses another company's journal and leaves no Draft", async ({
  company,
  otherCompany,
  as
}) => {
  const { journalId } = await postedJournal(otherCompany);
  const copied = await copyJournalEntry(as.employee(ACCOUNTING), {
    id: journalId
  });
  expect(copied.error).not.toBeNull();
  const drafts = await company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("status", "=", "Draft")
    .execute();
  expect(drafts).toEqual([]);
});

test("the reverse operation shows a Closed period's refusal as a rule", async ({
  company,
  as
}) => {
  const { journalId } = await postedJournal(company);
  await company.db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", company.companyId)
    .where("startDate", "<=", company.periodEnd)
    .where("endDate", ">=", company.periodEnd)
    .execute();

  const reversed = await reverseJournalEntryOperation(as.employee(ACCOUNTING), {
    id: journalId,
    data: { postingDate: company.periodEnd }
  });
  expect(reversed.error).toMatchObject({
    category: "rule",
    message: "Accounting period is closed. Reopen it before posting."
  });
  expect(await reversalsOf(company, journalId)).toEqual([]);
});

test("Copy Entry copies the version the caller saw and refuses one saved since", async ({
  company,
  as
}) => {
  const { journalId } = await postedJournal(company, {
    updatedAt: "2026-01-02T03:04:05.123456+00:00"
  });
  const copy = (updatedAt: string | null) =>
    copyJournalEntry(as.employee(ACCOUNTING), { id: journalId, updatedAt });

  // Seen before that save (never saved), and a microsecond off it.
  for (const seen of [null, "2026-01-02T03:04:05.123457+00:00"]) {
    expect((await copy(seen)).error).toMatchObject({ category: "conflict" });
  }
  const drafts = () =>
    company.db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("status", "=", "Draft")
      .execute();
  expect(await drafts()).toEqual([]);

  // The same instant in another offset is the same version.
  expect((await copy("2026-01-02T05:04:05.123456+02:00")).error).toBeNull();
  expect(await drafts()).toHaveLength(1);
});
