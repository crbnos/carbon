// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company's statements in another currency: each period at its own rates.
// The translation arithmetic is in `accounting.translation.test.ts`.
import { computeReportPeriodBuckets } from "@carbon/utils/accounting";
import { insertCompany, newCompany } from "@tests/helpers/company";
import { type Db, withoutTriggers } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  applyCtaToReportPeriodSeries,
  getConsolidatedPeriodSeries,
  getFinancialStatementBalances,
  getFinancialStatementPeriodSeries
} from "~/modules/accounting/accounting.service";
import { NET_INCOME_ACCOUNT_ID } from "~/modules/accounting/types";

// Rates are every test's: a currency pair and dates no other test reads.
const SOURCE = "KMF";
const TARGET = "XOF";
const RATES = [
  ["2091-07-15", 1],
  ["2091-07-31", 1],
  // August averages 1.5 and closes at 2.
  ["2091-08-01", 1],
  ["2091-08-31", 2]
] as const;
const buckets = computeReportPeriodBuckets(
  "2091-07-01",
  "2091-08-31",
  "month",
  1
);

/** A company whose books hold cash 80 against sales 100 and expenses 20, the
 *  last on an account now inactive, behind more accounts than one page. */
async function createStatement(db: Db) {
  const f = await createInvoicedCompany(db);
  const id = (name: string) => `${f.companyId}-${name}`;
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    for (const [effectiveDate, rate] of RATES)
      await trx
        .insertInto("exchangeRate")
        .values([
          { currencyCode: SOURCE, effectiveDate, rate: 1 },
          { currencyCode: TARGET, effectiveDate, rate }
        ])
        .onConflict((oc) =>
          oc
            .columns(["currencyCode", "effectiveDate"])
            .doUpdateSet((eb) => ({ rate: eb.ref("excluded.rate") }))
        )
        .execute();
    await trx
      .updateTable("company")
      .set({ baseCurrencyCode: SOURCE })
      .where("id", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("journalLine")
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("account")
      .where("companyGroupId", "=", f.groupId)
      .execute();
    const account = {
      companyGroupId: f.groupId,
      createdBy: "system",
      incomeBalance: "Balance Sheet" as const
    };
    const income = { incomeBalance: "Income Statement" as const };
    const group = { isGroup: true };
    await trx
      .insertInto("account")
      .values(
        [
          { id: id("bs"), class: "Asset", ...group, isSystem: true },
          { id: id("assets"), class: "Asset", ...group, parentId: id("bs") },
          { id: id("cash"), class: "Asset", parentId: id("assets") },
          { id: id("equity"), class: "Equity", ...group, parentId: id("bs") },
          { id: id("cta"), class: "Equity", parentId: id("equity") },
          { id: id("retained"), class: "Equity", parentId: id("equity") },
          {
            id: id("is"),
            class: "Revenue",
            ...group,
            isSystem: true,
            ...income
          },
          {
            id: id("sales"),
            class: "Revenue",
            parentId: id("is"),
            consolidatedRate: "Average",
            ...income
          },
          {
            id: id("expense-group"),
            class: "Expense",
            ...group,
            parentId: id("is"),
            active: false,
            ...income
          },
          {
            id: id("expenses"),
            class: "Expense",
            parentId: id("expense-group"),
            consolidatedRate: "Average",
            active: false,
            ...income
          }
        ].map((row, index) => ({
          ...account,
          number: `9${index}`,
          name: row.id,
          ...row
        })) as never
      )
      .execute();
    await sql`INSERT INTO "account" ("id", "number", "name", "class", "incomeBalance", "parentId", "active", "companyGroupId", "createdBy")
      SELECT ${f.companyId} || '-old-' || n, '1' || lpad(n::text, 4, '0'), 'old ' || n, 'Asset', 'Balance Sheet', ${id("assets")}, false, ${f.groupId}, 'system'
      FROM generate_series(1, 1001) AS n`.execute(trx);
    const period = await trx
      .selectFrom("accountingPeriod")
      .select("id")
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: id("entry"),
        accountingPeriodId: period.id,
        companyId: f.companyId,
        sourceType: "Manual",
        status: "Posted",
        postingDate: "2091-07-10",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        [
          [id("cash"), 80],
          [id("sales"), 100],
          [id("expenses"), 20]
        ].map(([accountId, amount]) => ({
          accountId: accountId as string,
          amount: amount as number,
          description: "Entry",
          quantity: 1,
          journalId: journal.id,
          journalLineReference: id("entry"),
          companyId: f.companyId
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        currencyTranslationAccount: id("cta"),
        retainedEarningsAccount: id("retained")
      })
      .where("companyId", "=", f.companyId)
      .execute();
  });
  return { ...f, id };
}

test("a company's statements translate each period at its own rates and close with CTA", async ({
  client,
  db
}) => {
  const statement = await createStatement(db);
  try {
    const source = await getFinancialStatementPeriodSeries(
      client,
      statement.groupId,
      statement.companyId,
      {
        buckets,
        includeCurrentYearEarnings: true,
        translate: { targetCurrency: TARGET }
      }
    );
    expect(source.error).toBeNull();
    // July is at par. August: cash 80 at 2, income 80 at 1.5.
    expect(source.ctaByBucket).toEqual({ "2091-07": 0, "2091-08": 40 });
    const cells = (chart: typeof source.data, bucket: string) =>
      Object.fromEntries(
        chart!.map((account) => [account.id, account.periods[bucket]])
      );
    expect(
      cells(source.data, "2091-08")[statement.id("expense-group")]
        ?.translatedBalance
    ).toBe(30);

    const adjusted = await applyCtaToReportPeriodSeries(
      client,
      statement.groupId,
      statement.companyId,
      {
        accounts: source.data!,
        bucketKeys: buckets.map(({ key }) => key),
        ctaByBucket: source.ctaByBucket
      }
    );
    expect(adjusted.error).toBeNull();
    expect(cells(adjusted.data, "2091-08")).toMatchObject({
      [statement.id("cash")]: { translatedBalance: 160 },
      [NET_INCOME_ACCOUNT_ID]: {
        balanceAtDate: 80,
        translatedBalance: 120
      },
      [statement.id("cta")]: { translatedBalance: 40 },
      [statement.id("equity")]: { translatedBalance: 160 },
      [statement.id("bs")]: { translatedBalance: 0 }
    });
    expect(cells(adjusted.data, "2091-07")).toMatchObject({
      [statement.id("cash")]: { translatedBalance: 80 },
      [statement.id("cta")]: { translatedBalance: 0 }
    });

    const single = await getFinancialStatementBalances(
      client,
      statement.groupId,
      statement.companyId,
      {
        startDate: "2091-08-01",
        endDate: "2091-08-31",
        includeCurrentYearEarnings: true
      }
    );
    expect(
      Object.fromEntries(
        single.data!.map((account) => [account.id, account.balanceAtDate])
      )
    ).toMatchObject({
      [statement.id("expenses")]: 20,
      [NET_INCOME_ACCOUNT_ID]: 80
    });
  } finally {
    await statement.db
      .deleteFrom("exchangeRate")
      .where("currencyCode", "in", [SOURCE, TARGET])
      .where(
        "effectiveDate",
        "in",
        RATES.map(([date]) => date)
      )
      .execute();
  }
});

test("eliminations close with the parent in April, keeping January earnings net of intercompany profit", async ({
  client,
  db
}) => {
  const parent = await createStatement(db);
  const shell = { ...newCompany(), groupId: parent.groupId };
  await withoutTriggers(db, async (trx) => {
    await trx
      .insertInto("fiscalYearSettings")
      .values({
        companyId: parent.companyId,
        startMonth: "April",
        updatedBy: "system"
      })
      .onConflict((oc) =>
        oc.column("companyId").doUpdateSet({ startMonth: "April" })
      )
      .execute();
    await insertCompany(trx, shell, { joinsGroup: true });
    await trx
      .updateTable("company")
      .set({
        isEliminationEntity: true,
        parentCompanyId: parent.companyId,
        baseCurrencyCode: SOURCE
      })
      .where("id", "=", shell.companyId)
      .execute();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: shell.account("elimination"),
        companyId: shell.companyId,
        sourceType: "Manual",
        status: "Posted",
        postingDate: "2091-12-31",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        ["cash", "sales"].map((name) => ({
          companyId: shell.companyId,
          journalId: journal.id,
          journalLineReference: shell.account(name),
          accountId: parent.id(name),
          amount: -40
        }))
      )
      .execute();
  });

  const report = await getConsolidatedPeriodSeries(
    client,
    parent.groupId,
    [parent.companyId],
    SOURCE,
    {
      buckets: computeReportPeriodBuckets(
        "2092-01-01",
        "2092-04-30",
        "month",
        4
      ),
      includeCurrentYearEarnings: true
    }
  );
  expect(report.error).toBeNull();
  // The parent earned 80, of which 40 was intercompany profit.
  const periods = (id: string) =>
    report.data?.find((row) => row.id === id)?.periods;
  // Assert the public row ID independently of the report implementation.
  expect(periods("net-income")).toMatchObject({
    "2092-01": { translatedBalance: 40 },
    "2092-04": { translatedBalance: 0 }
  });
  expect(periods(parent.id("retained"))).toMatchObject({
    "2092-01": { translatedBalance: 0 },
    "2092-04": { translatedBalance: 40 }
  });
});

test("a statement with no rate for its currency is refused, not partly translated", async ({
  client,
  db
}) => {
  const statement = await createStatement(db);
  const result = await getFinancialStatementPeriodSeries(
    client,
    statement.groupId,
    statement.companyId,
    { buckets, translate: { targetCurrency: "no rate" } }
  );
  expect(result).toEqual({
    data: null,
    ctaByBucket: {},
    error: {
      message: expect.stringContaining("No exchange rate available")
    }
  });
});
