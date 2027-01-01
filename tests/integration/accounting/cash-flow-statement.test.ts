// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Statement of Cash Flows (Indirect Method) integration tests against live
// Postgres RPCs (`accountTreeBalancePeriodSeries`, `getConsolidationRates`),
// the `getCashFlowStatement` service operation, and the Balance Sheet readers.

import { resolveCashFlowCategory } from "@carbon/database/cash-flow";
import { debitSigned, isAccountClass } from "@carbon/database/ledger";
import { round } from "@carbon/database/precision";
import { computeReportPeriodBuckets } from "@carbon/utils/accounting";
import { callersOf } from "@tests/helpers/callers";
import {
  insertCompany,
  newCompany,
  unwrap,
  USER
} from "@tests/helpers/company";
import { type Db, withoutTriggers } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import type { claims } from "@tests/helpers/test-context";
import { sql } from "kysely";
import { getCashFlowStatement } from "~/modules/accounting/accounting.server";
import {
  getCashFlowStatementPeriodSeries,
  getConsolidatedPeriodSeries,
  getFinancialStatementPeriodSeries
} from "~/modules/accounting/accounting.service";

const reporting = { "accounting.reporting": ["view"] } satisfies Parameters<
  typeof claims
>[0];

type SeedAccountSpec = {
  key: string;
  number: string;
  name: string;
  class: "Asset" | "Liability" | "Equity" | "Revenue" | "Expense";
  incomeBalance: "Balance Sheet" | "Income Statement";
  accountType?: string | null;
  consolidatedRate?: "Current" | "Average" | "Historical";
  cashFlowCategory?: "Operating" | "Investing" | "Financing" | "Cash" | null;
  isGroup?: boolean;
  isSystem?: boolean;
  parentKey?: string | null;
};

const BASE_CHART: SeedAccountSpec[] = [
  {
    key: "bs",
    number: "0",
    name: "Balance Sheet",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    isGroup: true,
    isSystem: true
  },
  {
    key: "assets",
    number: "1000",
    name: "Assets",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    isGroup: true,
    parentKey: "bs"
  },
  {
    key: "cash",
    number: "1010",
    name: "Operating Checking",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Bank",
    consolidatedRate: "Current",
    parentKey: "assets"
  },
  {
    key: "ar",
    number: "1100",
    name: "Accounts Receivable",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Accounts Receivable",
    consolidatedRate: "Current",
    parentKey: "assets"
  },
  {
    key: "inventory",
    number: "1200",
    name: "Raw Materials Inventory",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Inventory",
    consolidatedRate: "Current",
    parentKey: "assets"
  },
  {
    key: "fixed-asset",
    number: "1300",
    name: "Machinery & Equipment",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Fixed Asset",
    consolidatedRate: "Current",
    parentKey: "assets"
  },
  {
    key: "accum-depr",
    number: "1330",
    name: "Accumulated Depreciation",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Accumulated Depreciation",
    consolidatedRate: "Current",
    parentKey: "assets"
  },
  {
    key: "liabilities",
    number: "2000",
    name: "Liabilities",
    class: "Liability",
    incomeBalance: "Balance Sheet",
    isGroup: true,
    parentKey: "bs"
  },
  {
    key: "ap",
    number: "2010",
    name: "Accounts Payable",
    class: "Liability",
    incomeBalance: "Balance Sheet",
    accountType: "Accounts Payable",
    consolidatedRate: "Current",
    parentKey: "liabilities"
  },
  {
    key: "current-debt",
    number: "2150",
    name: "Current Portion of Long-Term Debt",
    class: "Liability",
    incomeBalance: "Balance Sheet",
    accountType: "Other Current Liability",
    consolidatedRate: "Current",
    parentKey: "liabilities"
  },
  {
    key: "lt-loan",
    number: "2500",
    name: "Equipment Term Loan",
    class: "Liability",
    incomeBalance: "Balance Sheet",
    accountType: "Long Term Liability",
    consolidatedRate: "Current",
    parentKey: "liabilities"
  },
  {
    key: "equity",
    number: "3000",
    name: "Equity",
    class: "Equity",
    incomeBalance: "Balance Sheet",
    isGroup: true,
    parentKey: "bs"
  },
  {
    key: "common-stock",
    number: "3010",
    name: "Common Stock",
    class: "Equity",
    incomeBalance: "Balance Sheet",
    accountType: "Equity - No Close",
    consolidatedRate: "Historical",
    parentKey: "equity"
  },
  {
    key: "retained",
    number: "3100",
    name: "Retained Earnings",
    class: "Equity",
    incomeBalance: "Balance Sheet",
    accountType: "Retained Earnings",
    consolidatedRate: "Historical",
    parentKey: "equity"
  },
  {
    key: "cta",
    number: "3200",
    name: "Currency Translation Adjustment",
    class: "Equity",
    incomeBalance: "Balance Sheet",
    accountType: "Equity - No Close",
    consolidatedRate: "Historical",
    parentKey: "equity"
  },
  {
    key: "is",
    number: "4",
    name: "Income Statement",
    class: "Revenue",
    incomeBalance: "Income Statement",
    isGroup: true,
    isSystem: true
  },
  {
    key: "sales",
    number: "4000",
    name: "Product Sales",
    class: "Revenue",
    incomeBalance: "Income Statement",
    accountType: "Income",
    consolidatedRate: "Average",
    parentKey: "is"
  },
  {
    key: "depr-exp",
    number: "6100",
    name: "Depreciation Expense",
    class: "Expense",
    incomeBalance: "Income Statement",
    accountType: "Expense",
    consolidatedRate: "Average",
    parentKey: "is"
  },
  {
    key: "rent-exp",
    number: "6200",
    name: "Facility Rent",
    class: "Expense",
    incomeBalance: "Income Statement",
    accountType: "Expense",
    consolidatedRate: "Average",
    parentKey: "is"
  }
];

async function seedChartAndCompany(
  db: Db,
  opts?: { baseCurrencyCode?: string; fiscalStartMonth?: string }
) {
  const f = await createInvoicedCompany(db);
  const id = (key: string) => `${f.companyId}-${key}`;

  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    if (opts?.baseCurrencyCode) {
      await trx
        .updateTable("company")
        .set({ baseCurrencyCode: opts.baseCurrencyCode })
        .where("id", "=", f.companyId)
        .execute();
    }
    if (opts?.fiscalStartMonth) {
      await trx
        .insertInto("fiscalYearSettings")
        .values({
          companyId: f.companyId,
          startMonth: opts.fiscalStartMonth as never,
          updatedBy: USER
        })
        .onConflict((oc) =>
          oc
            .column("companyId")
            .doUpdateSet({ startMonth: opts.fiscalStartMonth as never })
        )
        .execute();
    }
    await trx
      .deleteFrom("journalLine")
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("journal")
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("account")
      .where("companyGroupId", "=", f.groupId)
      .execute();

    await trx
      .insertInto("account")
      .values(
        BASE_CHART.map((row) => ({
          id: id(row.key),
          number: row.number,
          name: row.name,
          class: row.class,
          incomeBalance: row.incomeBalance,
          accountType: (row.accountType ?? null) as never,
          consolidatedRate: (row.consolidatedRate ?? "Current") as never,
          cashFlowCategory: (row.cashFlowCategory ?? null) as never,
          isGroup: row.isGroup ?? false,
          isSystem: row.isSystem ?? false,
          parentId: row.parentKey ? id(row.parentKey) : null,
          active: true,
          companyGroupId: f.groupId,
          createdBy: USER
        }))
      )
      .execute();

    await trx
      .updateTable("accountDefault")
      .set({
        retainedEarningsAccount: id("retained"),
        currencyTranslationAccount: id("cta")
      })
      .where("companyId", "=", f.companyId)
      .execute();
  });

  async function postJournal(
    companyId: string,
    journalKey: string,
    postingDate: string,
    lines: Array<[accountKey: string, naturalAmount: number]>
  ) {
    await withoutTriggers(db, async (trx) => {
      const journal = await trx
        .insertInto("journal")
        .values({
          journalEntryId: `${companyId}-${journalKey}`,
          companyId,
          sourceType: "Manual",
          status: "Posted",
          postingDate,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      await trx
        .insertInto("journalLine")
        .values(
          lines.map(([accountKey, amount], index) => ({
            accountId: id(accountKey),
            amount,
            description: `${journalKey}-${index}`,
            quantity: 1,
            journalId: journal.id,
            journalLineReference: `${companyId}-${journalKey}`,
            companyId
          }))
        )
        .execute();
    });
  }

  return { ...f, id, postJournal };
}

function sumBalanceSheetCash(
  accounts: Array<{
    id: string;
    isGroup: boolean | null;
    isSystem?: boolean | null;
    class: string | null;
    incomeBalance: string | null;
    accountType: string | null;
    cashFlowCategory?: string | null;
    periods: Record<
      string,
      { balanceAtDate: number; translatedBalance?: number }
    >;
  }>,
  bucketKey: string,
  translated = false
): number {
  let sum = 0;
  for (const account of accounts) {
    if (account.isGroup || account.isSystem) continue;
    if (resolveCashFlowCategory(account) !== "Cash") continue;
    if (!isAccountClass(account.class)) continue;
    const cell = account.periods[bucketKey];
    const balance = translated
      ? (cell?.translatedBalance ?? 0)
      : (cell?.balanceAtDate ?? 0);
    sum += debitSigned(account.class, balance);
  }
  return round(sum);
}

test("the ledger, cash flow and translated balance sheet retain same-currency sub-cent amounts", async ({
  db,
  client
}) => {
  const f = await seedChartAndCompany(db, { baseCurrencyCode: "USD" });
  await f.postJournal(f.companyId, "prior", "2025-12-31", [
    ["cash", 29500.794999],
    ["sales", 29500.794999]
  ]);
  await f.postJournal(f.companyId, "late-sale", "2026-01-03", [
    ["cash", 125],
    ["sales", 125]
  ]);
  const buckets = computeReportPeriodBuckets(
    "2026-01-01",
    "2026-01-31",
    "month",
    1
  );
  const report = (useTranslated: boolean) =>
    getCashFlowStatementPeriodSeries(db, client, f.groupId, [f.companyId], {
      buckets,
      targetCurrency: "USD",
      useTranslated
    });
  const [native, translated, balanceSheet] = await Promise.all([
    report(false),
    report(true),
    getConsolidatedPeriodSeries(
      client,
      f.groupId,
      [f.companyId],
      "USD",
      { buckets, includeCurrentYearEarnings: true },
      client
    )
  ]);
  for (const result of [native, translated]) {
    expect(result.error).toBeNull();
    expect(result.data?.beginningCash["2026-01"]).toBe(29500.794999);
    expect(result.data?.endingCash["2026-01"]).toBe(29625.794999);
  }
  expect(balanceSheet.error).toBeNull();
  const january = (key: string) =>
    balanceSheet.data?.find((row) => row.id === f.id(key))?.periods["2026-01"];
  expect(january("cash")?.translatedBalance).toBe(29625.794999);
  // A virtual close moves the whole December profit, including the fraction
  // below the posting scale. No new journal absorbs a difference.
  expect(january("retained")?.balanceAtDate).toBe(29500.794999);
  expect(january("retained")?.yearEndClose).toBe(29500.794999);
  expect(january("bs")?.translatedBalance).toBe(0);
});

test("a seller note has no cash effect but a cash loan and purchase show both flows", async ({
  db,
  client
}) => {
  const f = await seedChartAndCompany(db);
  await f.postJournal(f.companyId, "seller-note", "2026-01-31", [
    ["fixed-asset", 10000],
    ["lt-loan", 10000]
  ]);
  await f.postJournal(f.companyId, "cash-loan", "2026-02-01", [
    ["cash", 10000],
    ["lt-loan", 10000]
  ]);
  await f.postJournal(f.companyId, "purchase", "2026-02-01", [
    ["fixed-asset", 10000],
    ["cash", -10000]
  ]);
  const caller = callersOf(f, client).employee(reporting);
  const { statement } = unwrap(
    await getCashFlowStatement(caller, {
      startDate: "2026-01-01",
      endDate: "2026-02-28",
      columns: "month"
    })
  );
  expect(statement.investingTotal).toEqual({ "2026-01": 0, "2026-02": -10000 });
  expect(statement.financingTotal).toEqual({ "2026-01": 0, "2026-02": 10000 });
  expect(statement.netChangeInCash).toEqual({ "2026-01": 0, "2026-02": 0 });
});

test("single-company multi-period tie-out across invoices, payments, fixed assets, depreciation, loans, and cashFlowCategory overrides", async ({
  client,
  db
}) => {
  const f = await seedChartAndCompany(db);
  const actor = callersOf(f, client);

  // Opening capitalization on 2025-12-31: Cash $10,000, Common Stock $10,000
  await f.postJournal(f.companyId, "opening", "2025-12-31", [
    ["cash", 10000],
    ["common-stock", 10000]
  ]);

  // Month 1 (2026-01):
  // - Sales invoice $5,000 on AR; collect $3,000 cash
  await f.postJournal(f.companyId, "jan-invoice", "2026-01-10", [
    ["ar", 5000],
    ["sales", 5000]
  ]);
  await f.postJournal(f.companyId, "jan-payment", "2026-01-15", [
    ["cash", 3000],
    ["ar", -3000]
  ]);
  // - Purchase inventory $1,500 on AP
  await f.postJournal(f.companyId, "jan-inv-purchase", "2026-01-18", [
    ["inventory", 1500],
    ["ap", 1500]
  ]);
  // - Buy fixed asset $4,000 cash
  await f.postJournal(f.companyId, "jan-fixed-asset", "2026-01-20", [
    ["fixed-asset", 4000],
    ["cash", -4000]
  ]);
  // - Depreciation run $500 (Dr Depr Exp 500, Cr Accum Depr -500 natural Asset)
  await f.postJournal(f.companyId, "jan-depreciation", "2026-01-31", [
    ["depr-exp", 500],
    ["accum-depr", -500]
  ]);
  // - Draw $2,500 long-term loan + $600 current portion of debt (Other Current Liability)
  await f.postJournal(f.companyId, "jan-loans", "2026-01-25", [
    ["cash", 3100],
    ["lt-loan", 2500],
    ["current-debt", 600]
  ]);

  // Month 2 (2026-02):
  // - Collect remaining $2,000 AR
  await f.postJournal(f.companyId, "feb-ar-collect", "2026-02-05", [
    ["cash", 2000],
    ["ar", -2000]
  ]);
  // - Pay $1,000 AP
  await f.postJournal(f.companyId, "feb-ap-pay", "2026-02-10", [
    ["ap", -1000],
    ["cash", -1000]
  ]);
  // - Pay $800 rent and $400 dividend from Retained Earnings
  await f.postJournal(f.companyId, "feb-rent", "2026-02-15", [
    ["rent-exp", 800],
    ["cash", -800]
  ]);
  await f.postJournal(f.companyId, "feb-dividend", "2026-02-20", [
    ["retained", -400],
    ["cash", -400]
  ]);
  // - Depreciation run $500
  await f.postJournal(f.companyId, "feb-depreciation", "2026-02-28", [
    ["depr-exp", 500],
    ["accum-depr", -500]
  ]);

  const caller = actor.employee(reporting);

  // Unauthorized caller without accounting.reporting: View is refused
  const denied = await getCashFlowStatement(actor.employee({}), {
    startDate: "2026-01-01",
    endDate: "2026-02-28"
  });
  expect(denied.isErr() && denied.error.category).toBe("forbidden");

  // Reversed date range returns ValidationError and unknown company returns NotFoundError
  const invalidDates = await getCashFlowStatement(caller, {
    startDate: "2026-03-01",
    endDate: "2026-02-01"
  });
  expect(invalidDates.isErr() && invalidDates.error.category).toBe(
    "validation"
  );

  const unknownCompany = await getCashFlowStatement(caller, {
    startDate: "2026-01-01",
    endDate: "2026-02-28",
    companies: "company-does-not-exist"
  });
  expect(unknownCompany.isErr() && unknownCompany.error.category).toBe(
    "notFound"
  );

  // Monthly columns via server op (`POST /api/v1/accounting/getCashFlowStatement`)
  const monthly = unwrap(
    await getCashFlowStatement(caller, {
      startDate: "2026-01-01",
      endDate: "2026-02-28",
      columns: "month"
    })
  );
  const { statement } = monthly;

  // Before override: Current Debt (+600) defaults to Operating working capital
  expect(statement.netIncome).toEqual({ "2026-01": 4500, "2026-02": -1300 });
  expect(statement.nonCashAdjustmentsTotal).toEqual({
    "2026-01": 500,
    "2026-02": 500
  });
  expect(statement.workingCapitalTotal).toEqual({
    "2026-01": -1400,
    "2026-02": 1000
  });
  expect(statement.operatingTotal).toEqual({
    "2026-01": 3600,
    "2026-02": 200
  });
  expect(statement.investingTotal).toEqual({ "2026-01": -4000, "2026-02": 0 });
  expect(statement.financingTotal).toEqual({
    "2026-01": 2500,
    "2026-02": -400
  });
  expect(statement.beginningCash).toEqual({
    "2026-01": 10000,
    "2026-02": 12100
  });
  expect(statement.netChangeInCash).toEqual({
    "2026-01": 2100,
    "2026-02": -200
  });
  expect(statement.endingCash).toEqual({ "2026-01": 12100, "2026-02": 11900 });

  // Compare directly against Balance Sheet Cash & Cash Equivalents
  const balanceSheet = await getFinancialStatementPeriodSeries(
    client,
    f.groupId,
    f.companyId,
    {
      buckets: monthly.periods,
      includeCurrentYearEarnings: true
    }
  );
  expect(balanceSheet.error).toBeNull();
  for (const key of statement.bucketKeys) {
    const sumActivities = round(
      statement.operatingTotal[key]! +
        statement.investingTotal[key]! +
        statement.financingTotal[key]!
    );
    expect(sumActivities).toBe(statement.netChangeInCash[key]);
    expect(
      round(statement.beginningCash[key]! + statement.netChangeInCash[key]!)
    ).toBe(statement.endingCash[key]);
    expect(statement.endingCash[key]).toBe(
      sumBalanceSheetCash(balanceSheet.data!, key)
    );
  }

  // Quarter, Year, and Total columns also tie out to Balance Sheet Cash ($11,900)
  for (const columns of ["quarter", "year", "total"] as const) {
    const res = unwrap(
      await getCashFlowStatement(caller, {
        startDate: "2026-01-01",
        endDate: "2026-02-28",
        columns
      })
    );
    const key = res.statement.bucketKeys[0]!;
    expect(res.statement.beginningCash[key]).toBe(10000);
    expect(res.statement.netChangeInCash[key]).toBe(1900);
    expect(res.statement.endingCash[key]).toBe(11900);
    expect(
      round(
        res.statement.operatingTotal[key]! +
          res.statement.investingTotal[key]! +
          res.statement.financingTotal[key]!
      )
    ).toBe(1900);
  }

  // Override Current Portion of Long-Term Debt to Financing
  await db
    .updateTable("account")
    .set({ cashFlowCategory: "Financing" })
    .where("id", "=", f.id("current-debt"))
    .where("companyGroupId", "=", f.groupId)
    .execute();

  const afterOverride = unwrap(
    await getCashFlowStatement(caller, {
      startDate: "2026-01-01",
      endDate: "2026-02-28",
      columns: "month"
    })
  );
  expect(afterOverride.statement.operatingTotal).toEqual({
    "2026-01": 3000,
    "2026-02": 200
  });
  expect(afterOverride.statement.financingTotal).toEqual({
    "2026-01": 3100,
    "2026-02": -400
  });
  expect(
    afterOverride.statement.sections.financing.lines.map((l) => l.accountId)
  ).toContain(f.id("current-debt"));
  expect(afterOverride.statement.endingCash).toEqual({
    "2026-01": 12100,
    "2026-02": 11900
  });
});

test("multi-year fiscal boundary never double-counts Net Income across virtual year-end close", async ({
  client,
  db
}) => {
  // Non-January fiscal year starting April: FY2026 ends 2026-03-31, FY2027 starts 2026-04-01.
  const f = await seedChartAndCompany(db, { fiscalStartMonth: "April" });
  const actor = callersOf(f, client);

  await f.postJournal(f.companyId, "fy1-sale", "2026-02-15", [
    ["cash", 1200],
    ["sales", 1200]
  ]);
  await f.postJournal(f.companyId, "fy1-mar-sale", "2026-03-20", [
    ["cash", 800],
    ["sales", 800]
  ]);
  await f.postJournal(f.companyId, "fy2-apr-sale", "2026-04-15", [
    ["cash", 500],
    ["sales", 500]
  ]);

  const caller = actor.employee(reporting);

  const monthly = unwrap(
    await getCashFlowStatement(caller, {
      startDate: "2026-02-01",
      endDate: "2026-04-30",
      columns: "month"
    })
  );
  const { statement } = monthly;

  // No Net Income double-count in April when FY2026 virtually rolls into Retained Earnings
  expect(statement.netIncome).toEqual({
    "2026-02": 1200,
    "2026-03": 800,
    "2026-04": 500
  });
  expect(statement.operatingTotal).toEqual({
    "2026-02": 1200,
    "2026-03": 800,
    "2026-04": 500
  });
  expect(statement.financingTotal).toEqual({
    "2026-02": 0,
    "2026-03": 0,
    "2026-04": 0
  });
  expect(statement.beginningCash).toEqual({
    "2026-02": 0,
    "2026-03": 1200,
    "2026-04": 2000
  });
  expect(statement.endingCash).toEqual({
    "2026-02": 1200,
    "2026-03": 2000,
    "2026-04": 2500
  });

  // Verify Ending Cash matches Balance Sheet (which DOES run virtual close + NET_INCOME_ACCOUNT_ID)
  const bs = await getFinancialStatementPeriodSeries(
    client,
    f.groupId,
    f.companyId,
    {
      buckets: monthly.periods,
      includeCurrentYearEarnings: true,
      fiscalStartMonth: 4
    }
  );
  expect(bs.error).toBeNull();
  for (const key of statement.bucketKeys) {
    expect(statement.endingCash[key]).toBe(sumBalanceSheetCash(bs.data!, key));
  }

  // Yearly buckets across the April fiscal boundary: FY2026 and FY2027
  const yearly = unwrap(
    await getCashFlowStatement(caller, {
      startDate: "2026-02-01",
      endDate: "2026-04-30",
      columns: "year"
    })
  );
  expect(yearly.statement.bucketKeys).toEqual(["FY2026", "FY2027"]);
  expect(yearly.statement.operatingTotal).toEqual({
    FY2026: 2000,
    FY2027: 500
  });
  expect(yearly.statement.financingTotal).toEqual({ FY2026: 0, FY2027: 0 });
  expect(yearly.statement.beginningCash).toEqual({ FY2026: 0, FY2027: 2000 });
  expect(yearly.statement.endingCash).toEqual({ FY2026: 2000, FY2027: 2500 });
});

test("multi-company FX consolidation isolates Effect of Exchange Rate Changes on Cash and ties to Consolidated Balance Sheet to $0.00", async ({
  client,
  db
}) => {
  // Dedicated currency pair and future dates isolated from other tests
  const SUB_CURRENCY = "KMF";
  const PARENT_CURRENCY = "XOF";
  const RATES = [
    ["2092-05-31", 1.0],
    // June averages 1.05, closes 1.10
    ["2092-06-01", 1.0],
    ["2092-06-30", 1.1],
    // July averages 1.15, closes 1.20
    ["2092-07-01", 1.1],
    ["2092-07-31", 1.2]
  ] as const;

  const parent = await seedChartAndCompany(db, {
    baseCurrencyCode: PARENT_CURRENCY
  });
  const subsidiary = { ...newCompany(), groupId: parent.groupId };

  try {
    await withoutTriggers(db, async (trx) => {
      for (const [effectiveDate, rate] of RATES) {
        await trx
          .insertInto("exchangeRate")
          .values([
            { currencyCode: SUB_CURRENCY, effectiveDate, rate: 1 },
            { currencyCode: PARENT_CURRENCY, effectiveDate, rate }
          ])
          .onConflict((oc) =>
            oc
              .columns(["currencyCode", "effectiveDate"])
              .doUpdateSet((eb) => ({ rate: eb.ref("excluded.rate") }))
          )
          .execute();
      }
      await insertCompany(trx, subsidiary, { joinsGroup: true });
      await trx
        .updateTable("company")
        .set({
          parentCompanyId: parent.companyId,
          baseCurrencyCode: SUB_CURRENCY
        })
        .where("id", "=", subsidiary.companyId)
        .execute();
      await trx
        .updateTable("accountDefault")
        .set({
          retainedEarningsAccount: parent.id("retained"),
          currencyTranslationAccount: parent.id("cta")
        })
        .where("companyId", "=", subsidiary.companyId)
        .execute();
    });

    // Foreign subsidiary June: equity infusion 100 (avg 1.05 => $105; close 1.10 => $110; FX +$5)
    await parent.postJournal(
      subsidiary.companyId,
      "sub-june-eq",
      "2092-06-15",
      [
        ["cash", 100],
        ["common-stock", 100]
      ]
    );

    await parent.postJournal(
      subsidiary.companyId,
      "seller-note",
      "2092-06-30",
      [
        ["fixed-asset", 10000],
        ["lt-loan", 10000]
      ]
    );

    // Foreign subsidiary July: cash sale 50 (avg 1.15 => $57.50) + credit sale 100 (zero cash)
    await parent.postJournal(
      subsidiary.companyId,
      "sub-july-sales",
      "2092-07-10",
      [
        ["cash", 50],
        ["ar", 100],
        ["sales", 150]
      ]
    );

    // Parent company July (presentation currency, rate 1.00): cash sale 200
    await parent.postJournal(parent.companyId, "par-july-sale", "2092-07-12", [
      ["cash", 200],
      ["sales", 200]
    ]);

    const buckets = computeReportPeriodBuckets(
      "2092-06-01",
      "2092-07-31",
      "month",
      1
    );

    const [cashFlow, consolidatedBs] = await Promise.all([
      getCashFlowStatementPeriodSeries(
        db,
        client,
        parent.groupId,
        [parent.companyId, subsidiary.companyId],
        {
          buckets,
          targetCurrency: PARENT_CURRENCY,
          useTranslated: true
        },
        client
      ),
      getConsolidatedPeriodSeries(
        client,
        parent.groupId,
        [parent.companyId, subsidiary.companyId],
        PARENT_CURRENCY,
        {
          buckets,
          includeCurrentYearEarnings: true
        },
        client
      )
    ]);

    expect(cashFlow.error).toBeNull();
    expect(consolidatedBs.error).toBeNull();
    const cf = cashFlow.data!;

    expect(cf.showFxEffect).toBe(true);
    expect(cf.beginningCash).toEqual({ "2092-06": 0, "2092-07": 110 });
    // July Operating = Parent $200 + Sub cash sale (50 * 1.15 = $57.50);
    // credit sale of 100 adds +115 Net Income and -115 AR = $0 (no AR FX leakage!)
    expect(cf.operatingTotal).toEqual({ "2092-06": 0, "2092-07": 257.5 });
    expect(cf.investingTotal).toEqual({ "2092-06": 0, "2092-07": 0 });
    expect(cf.financingTotal).toEqual({ "2092-06": 105, "2092-07": 0 });
    // June FX = 100*(1.10 - 1.05) = +5
    // July FX = 100*(1.20 - 1.10) + 50*(1.20 - 1.15) = +10 + 2.5 = +12.5
    expect(cf.fxEffectOnCash).toEqual({ "2092-06": 5, "2092-07": 12.5 });
    expect(cf.netChangeInCash).toEqual({ "2092-06": 110, "2092-07": 270 });
    expect(cf.endingCash).toEqual({ "2092-06": 110, "2092-07": 380 });

    // Every bucket reconciles to Consolidated Balance Sheet Cash to $0.00
    for (const key of cf.bucketKeys) {
      const reconciledEnding = round(
        cf.beginningCash[key]! +
          cf.operatingTotal[key]! +
          cf.investingTotal[key]! +
          cf.financingTotal[key]! +
          cf.fxEffectOnCash[key]!
      );
      expect(reconciledEnding).toBe(cf.endingCash[key]);
      expect(cf.endingCash[key]).toBe(
        sumBalanceSheetCash(consolidatedBs.data!, key, true)
      );
    }
  } finally {
    await db
      .deleteFrom("exchangeRate")
      .where("currencyCode", "in", [SUB_CURRENCY, PARENT_CURRENCY])
      .where(
        "effectiveDate",
        "in",
        RATES.map(([date]) => date)
      )
      .execute();
  }
});
