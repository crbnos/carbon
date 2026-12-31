// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type AccountDefaultsRow,
  type AccountImportContext,
  type AccountType,
  type AccountUsage,
  assetClassKey,
  consolidatedRateForClass,
  defaultAccountError,
  type ChartAccount,
  type ChartImportRow,
  type DefaultImportRow,
  FIXED_ASSET_CLASS_COLUMNS,
  incomeBalanceOf,
  isApplicable,
  planAccountImport,
  requiredRoles
} from "./account-import";
import { ACCOUNT_DEFAULT_COLUMNS } from "./accounting-cutover/shared";
import { DEFAULT_FALLBACKS } from "./journal-posting-status";

const group = (
  id: string,
  name: string,
  cls: ChartAccount["class"],
  incomeBalance: ChartAccount["incomeBalance"],
  parentId: string | null,
  isSystem = false
): ChartAccount => ({
  id,
  number: null,
  name,
  class: cls,
  accountType: null,
  incomeBalance,
  parentId,
  isGroup: true,
  isSystem,
  active: true
});

const leaf = (
  number: string,
  name: string,
  cls: NonNullable<ChartAccount["class"]>,
  parentId: string,
  accountType: AccountType,
  active = true
): ChartAccount => ({
  id: `a${number}`,
  number,
  name,
  class: cls,
  accountType,
  incomeBalance: incomeBalanceOf(cls),
  parentId,
  isGroup: false,
  isSystem: false,
  active
});

/** Carbon's chart before the import. */
const CHART: ChartAccount[] = [
  group("bs", "Balance Sheet", null, "Balance Sheet", null, true),
  group("is", "Income Statement", null, "Income Statement", null, true),
  group("ca", "Current Assets", "Asset", "Balance Sheet", "bs"),
  group("fa", "Fixed Assets", "Asset", "Balance Sheet", "bs"),
  group("eq", "Equity", "Equity", "Balance Sheet", "bs"),
  group("rev", "Revenue", "Revenue", "Income Statement", "is"),
  group("exp", "Expenses", "Expense", "Income Statement", "is"),
  leaf("1010", "Bank - Cash", "Asset", "ca", "Bank"),
  leaf("1110", "Receivables", "Asset", "ca", "Accounts Receivable"),
  leaf("1310", "Raw Materials", "Asset", "ca", "Inventory"),
  leaf("1320", "Finished Goods", "Asset", "ca", "Inventory"),
  leaf("1500", "Buildings", "Asset", "fa", "Fixed Asset"),
  leaf(
    "1510",
    "Accumulated Depreciation",
    "Asset",
    "fa",
    "Accumulated Depreciation"
  ),
  leaf("1900", "Petty Cash", "Asset", "ca", "Cash"),
  leaf("3400", "Migration Clearing", "Equity", "eq", "Equity - No Close"),
  leaf("3900", "Retained Earnings", "Equity", "eq", "Retained Earnings"),
  leaf("4010", "Sales", "Revenue", "rev", "Income"),
  leaf("4050", "Shipping Revenue", "Revenue", "rev", "Income"),
  leaf("4090", "Old Sales", "Revenue", "rev", "Income", false),
  leaf("4140", "Gain on Disposal", "Revenue", "rev", "Other Income"),
  leaf("6310", "Depreciation Expense", "Expense", "exp", "Expense"),
  leaf("6320", "Loss on Disposal", "Expense", "exp", "Other Expense")
];

function defaults(): AccountDefaultsRow {
  const row = Object.fromEntries(
    ACCOUNT_DEFAULT_COLUMNS.map((c) => [c, null])
  ) as AccountDefaultsRow;
  row.salesAccount = "a4010";
  row.salesShippingRevenueAccount = "a4050";
  row.receivablesAccount = "a1110";
  row.bankCashAccount = "a1010";
  row.bankLocalCurrencyAccount = "a1010";
  row.rawMaterialsAccount = "a1310";
  row.finishedGoodsAccount = "a1320";
  row.retainedEarningsAccount = "a3900";
  row.migrationClearingAccount = "a3400";
  return row;
}

function context(
  overrides: {
    usage?: Record<string, Partial<AccountUsage>>;
    cutover?: boolean;
  } = {}
): AccountImportContext {
  return {
    chart: CHART,
    companies: [
      { id: "c1", name: "One", hasCutover: overrides.cutover ?? false },
      { id: "c2", name: "Two", hasCutover: false }
    ],
    defaultsByCompany: { c1: defaults(), c2: defaults() },
    fixedAssetClasses: ["c1", "c2"].map((companyId) => ({
      id: `fac-${companyId}`,
      companyId,
      name: "Buildings",
      accounts: {
        assetAccountId: "a1500",
        accumulatedDepreciationAccountId: "a1510",
        depreciationExpenseAccountId: "a6310",
        writeOffAccountId: "a6320",
        writeDownAccountId: "a6320",
        lossOnDisposalAccountId: "a6320",
        gainOnDisposalAccountId: "a4140"
      }
    })),
    usage: Object.fromEntries(
      Object.entries(overrides.usage ?? {}).map(([id, u]) => [
        id,
        { movableReferencesByCompany: {}, historyReferences: 0, ...u }
      ])
    ),
    importingCompanyId: "c1"
  };
}

/** The customer's chart of accounts. */
function customerChart(): ChartImportRow[] {
  const rows: [string, string, AccountType, string][] = [
    ["10000", "Checking", "Bank", "Cash & Bank"],
    ["11000", "Accounts Receivable", "Accounts Receivable", "Current Assets"],
    ["12000", "Inventory", "Inventory", "Current Assets"],
    ["15000", "Buildings", "Fixed Asset", "Fixed Assets"],
    [
      "15100",
      "Accumulated Depreciation",
      "Accumulated Depreciation",
      "Fixed Assets"
    ],
    ["30000", "Opening Balance Equity", "Equity - No Close", "Equity"],
    ["39000", "Retained Earnings", "Retained Earnings", "Equity"],
    ["40000", "Product Sales", "Income", "Revenue"],
    ["40500", "Shipping Revenue", "Income", "Revenue"],
    ["60000", "Depreciation", "Expense", "Operating Expenses"],
    ["70000", "Other Expense", "Other Expense", "Operating Expenses"]
  ];
  return rows.map(([number, name, accountType, group], i) => ({
    line: i + 2,
    number,
    name,
    class: null,
    accountType,
    group
  }));
}

const NUMBER_BY_ROLE: Record<string, string> = {
  salesAccount: "40000",
  salesShippingRevenueAccount: "40500",
  receivablesAccount: "11000",
  bankCashAccount: "10000",
  bankLocalCurrencyAccount: "10000",
  bankForeignCurrencyAccount: "10000",
  rawMaterialsAccount: "12000",
  finishedGoodsAccount: "12000",
  retainedEarningsAccount: "39000",
  migrationClearingAccount: "30000"
};

const NUMBER_BY_ASSET_COLUMN: Record<string, string> = {
  assetAccountId: "15000",
  accumulatedDepreciationAccountId: "15100",
  depreciationExpenseAccountId: "60000",
  writeOffAccountId: "70000",
  writeDownAccountId: "70000",
  lossOnDisposalAccountId: "70000",
  gainOnDisposalAccountId: "40000"
};

/** A complete default accounts file: every role and class account. */
function defaultsFile(
  overrides: Record<string, string | null> = {}
): DefaultImportRow[] {
  const rows: DefaultImportRow[] = [];
  let line = 2;
  for (const role of ACCOUNT_DEFAULT_COLUMNS) {
    rows.push({
      line: line++,
      key: role,
      number:
        role in overrides ? overrides[role]! : (NUMBER_BY_ROLE[role] ?? "70000")
    });
  }
  for (const column of FIXED_ASSET_CLASS_COLUMNS) {
    const k = assetClassKey("Buildings", column);
    rows.push({
      line: line++,
      key: k,
      number: k in overrides ? overrides[k]! : NUMBER_BY_ASSET_COLUMN[column]!
    });
  }
  return rows;
}

const NONE = { targets: {} };
// An edited default may point at an existing account outside the picker.
it.each([
  ["bankCashAccount", { active: false }, "invalid-bank-account"],
  ["bankLocalCurrencyAccount", { class: "Liability" }, "invalid-bank-account"],
  ["bankForeignCurrencyAccount", { accountType: "Cash" }, null],
  [
    "salesAccount",
    { class: "Revenue", active: false },
    "invalid-sales-account"
  ],
  [
    "salesShippingRevenueAccount",
    { class: "Revenue", incomeBalance: "Balance Sheet" },
    "invalid-shipping-revenue-account"
  ],
  [
    "retainedEarningsAccount",
    { class: "Equity", isGroup: true },
    "retained-earnings-not-equity"
  ],
  [
    "migrationClearingAccount",
    { class: "Equity", active: false },
    "migration-clearing-not-equity"
  ]
] as const)(
  "checks a saved %s against the posting account",
  (role, change, error) => {
    expect(
      defaultAccountError(role, {
        ...leaf("1010", "Checking", "Asset", "assets", "Bank"),
        ...change
      })
    ).toBe(error);
  }
);

it.each([
  ["Asset", "Current"],
  ["Liability", "Current"],
  ["Equity", "Historical"],
  ["Revenue", "Average"],
  ["Expense", "Average"]
] as const)(
  "defaults a new or reclassified %s account to the %s rate",
  (cls, rate) => {
    expect(consolidatedRateForClass(cls)).toBe(rate);
  }
);
const lineOf = (rows: ChartImportRow[], number: string) =>
  rows.find((r) => r.number === number)!.line;

describe("planAccountImport", () => {
  it("reserves a register's line per company, including inactive registers and two incoming merges", () => {
    const register = { companyId: "c2", active: true, hasActivity: false };
    const ctx = context({
      usage: {
        a1010: { bankRegisters: [{ ...register, active: false }] },
        a1900: {
          bankRegisters: [register],
          movableReferencesByCompany: { c2: 1 }
        }
      }
    });
    const chart = customerChart();
    const plan = () =>
      planAccountImport(chart, defaultsFile(), ctx, { targets: { a1900: 2 } });
    expect(plan().errors).toContainEqual({
      code: "bank-register-conflict",
      line: 2
    });
    ctx.usage.a1010!.bankRegisters = [{ ...register, companyId: "c1" }];
    expect(isApplicable(plan())).toBe(true);
    ctx.usage.a1910 = { ...ctx.usage.a1900! };
    ctx.chart = [...ctx.chart, leaf("1910", "Cash box", "Asset", "ca", "Cash")];
    const duplicate = planAccountImport(chart, defaultsFile(), ctx, {
      targets: { a1900: 2, a1910: 2 }
    });
    expect(duplicate.errors).toContainEqual({
      code: "bank-register-conflict",
      line: 2
    });
  });

  it("keeps a register's class and refuses to merge its activity even into another asset", () => {
    const ctx = context({
      usage: {
        a1900: {
          bankRegisters: [{ companyId: "c2", active: true, hasActivity: true }],
          movableReferencesByCompany: { c2: 1 }
        }
      }
    });
    const chart = customerChart();
    const merge = planAccountImport(chart, defaultsFile(), ctx, {
      targets: { a1900: 2 }
    });
    expect(merge.errors).toContainEqual({
      code: "bank-register-has-activity",
      accountId: "a1900"
    });
    const defaults = ctx.defaultsByCompany.c1!;
    defaults.bankLocalCurrencyAccount = "a1900";
    expect(planAccountImport(chart, defaultsFile(), ctx, NONE).errors).toEqual(
      merge.errors
    );
    defaults.bankLocalCurrencyAccount = "a1010";
    chart.push({
      line: 13,
      number: "1900",
      name: "Card",
      class: "Liability",
      accountType: "Credit Card",
      group: "Cards"
    });
    const kept = planAccountImport(chart, defaultsFile(), ctx, NONE);
    expect(kept.errors).toContainEqual({
      code: "invalid-bank-register",
      line: 13
    });
  });

  it.each([
    ["salesAccount", "10000", "invalid-sales-account"],
    [
      "salesShippingRevenueAccount",
      "70000",
      "invalid-shipping-revenue-account"
    ],
    ["salesShippingRevenueAccount", "40000", "shipping-same-as-sales"],
    ["retainedEarningsAccount", "40000", "retained-earnings-not-equity"],
    ["bankLocalCurrencyAccount", "11000", "invalid-bank-account"]
  ])("refuses an incompatible posting account for %s", (role, number, code) => {
    const chart = customerChart();
    const plan = planAccountImport(
      chart,
      defaultsFile({ [role]: number }),
      context(),
      NONE
    );
    expect(plan.errors).toContainEqual({ code, line: lineOf(chart, number) });
  });

  it("updates the accounts behind the defaults and deletes the rest", () => {
    const chart = customerChart();
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.errors).toEqual([]);
    expect(plan.replacements).toEqual([]);
    expect(isApplicable(plan)).toBe(true);
    const claimed = Object.fromEntries(
      plan.claims.map((c) => [
        chart.find((r) => r.line === c.line)!.number,
        c.accountId
      ])
    );
    expect(claimed).toEqual({
      "10000": "a1010",
      "11000": "a1110",
      "12000": "a1310",
      "15000": "a1500",
      "15100": "a1510",
      "30000": "a3400",
      "39000": "a3900",
      "40000": "a4010",
      "40500": "a4050",
      "60000": "a6310",
      "70000": "a6320"
    });
    expect(plan.merges).toEqual([
      { sourceId: "a1320", targetLine: lineOf(chart, "12000") },
      { sourceId: "a4140", targetLine: lineOf(chart, "40000") }
    ]);
    // A merged account is not a plain delete.
    expect(plan.deletes.sort()).toEqual(["a1900", "a4090"]);
    expect(plan.creates).toEqual([]);
    // A kept account takes the customer number and name.
    expect(plan.updates.find((u) => u.accountId === "a3900")).toMatchObject({
      number: "39000",
      name: "Retained Earnings"
    });
  });

  it("sets every default of every company from the file", () => {
    const chart = customerChart();
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.roleMoves).toHaveLength(ACCOUNT_DEFAULT_COLUMNS.length);
    expect(plan.roleMoves).toContainEqual({
      role: "receivablesAccount",
      toLine: lineOf(chart, "11000")
    });
    expect(plan.assetClassMoves.map((m) => m.classId)).toEqual([
      "fac-c1",
      "fac-c2"
    ]);
    expect(plan.assetClassMoves[1]?.toLines.assetAccountId).toBe(
      lineOf(chart, "15000")
    );
  });

  it("keeps an omitted fallback per company, but clears a blank mapping", () => {
    const ctx = context();
    ctx.defaultsByCompany.c1!.serviceRevenueAccount = "a4010";
    ctx.defaultsByCompany.c2!.serviceRevenueAccount = "a4050";
    const rows = defaultsFile({ salesReturnsAccount: null }).filter(
      (row) => row.key !== "serviceRevenueAccount"
    );
    const plan = planAccountImport(customerChart(), rows, ctx, NONE);
    expect(isApplicable(plan)).toBe(true);
    expect(plan.roleMoves.map((move) => move.role)).not.toContain(
      "serviceRevenueAccount"
    );
    expect(plan.roleMoves).toContainEqual({
      role: "salesReturnsAccount",
      toLine: null
    });
  });

  it("reports an unknown optional code only as a bad number, not an omission", () => {
    const ctx = context();
    ctx.defaultsByCompany.c2!.scrapAccount = "a1900";
    const rows = defaultsFile({ scrapAccount: "missing" });
    const plan = planAccountImport(customerChart(), rows, ctx, NONE);
    expect(plan.errors.map((error) => error.code)).toEqual([
      "default-not-in-chart"
    ]);
    expect(plan.roleMoves.some((move) => move.role === "scrapAccount")).toBe(
      false
    );
  });

  it.each(["a1900", "a1320"])(
    "requires a decision before removing another company's omitted default %s",
    (accountId) => {
      const ctx = context();
      ctx.defaultsByCompany.c2!.scrapAccount = accountId;
      const rows = defaultsFile().filter((row) => row.key !== "scrapAccount");
      const plan = planAccountImport(customerChart(), rows, ctx, NONE);
      expect(plan.errors).toContainEqual({
        code: "omitted-default-in-use",
        key: "scrapAccount",
        companyId: "c2",
        accountId
      });
    }
  );

  it("an unclaimed account still in use needs a replacement", () => {
    const plan = planAccountImport(
      customerChart(),
      defaultsFile(),
      context({ usage: { a1900: { movableReferencesByCompany: { c2: 3 } } } }),
      NONE
    );
    expect(plan.replacements).toEqual([
      { accountId: "a1900", companyIds: ["c2"], targetLine: null }
    ]);
    expect(plan.deletes).not.toContain("a1900");
    expect(isApplicable(plan)).toBe(false);
  });

  it("a picked target merges it, and the review counts the moved records", () => {
    const chart = customerChart();
    const plan = planAccountImport(
      chart,
      defaultsFile(),
      context({ usage: { a1900: { movableReferencesByCompany: { c2: 3 } } } }),
      { targets: { a1900: lineOf(chart, "10000") } }
    );
    // The pick stays on the list, so the review can show and change it.
    expect(plan.replacements).toEqual([
      {
        accountId: "a1900",
        companyIds: ["c2"],
        targetLine: lineOf(chart, "10000")
      }
    ]);
    expect(isApplicable(plan)).toBe(true);
    expect(plan.merges).toContainEqual({
      sourceId: "a1900",
      targetLine: lineOf(chart, "10000")
    });
    expect(plan.companies).toEqual([
      { companyId: "c2", repointedReferences: 3 }
    ]);
  });

  it("refuses a target line that is not in the chart", () => {
    const plan = planAccountImport(
      customerChart(),
      defaultsFile(),
      context({ usage: { a1900: { movableReferencesByCompany: { c1: 1 } } } }),
      { targets: { a1900: 999 } }
    );
    expect(plan.errors).toContainEqual({
      code: "target-not-in-chart",
      accountId: "a1900",
      line: 999
    });
  });

  it("refuses to delete an account with posted history", () => {
    const plan = planAccountImport(
      customerChart(),
      defaultsFile(),
      context({ usage: { a1320: { historyReferences: 2 } } }),
      NONE
    );
    expect(plan.errors).toContainEqual({
      code: "account-has-history",
      accountId: "a1320"
    });
  });

  it("refuses once any company of the group has activated accounting", () => {
    const plan = planAccountImport(
      customerChart(),
      defaultsFile(),
      context({ cutover: true }),
      NONE
    );
    expect(plan.errors).toEqual([
      { code: "accounting-activated", companyId: "c1" }
    ]);
    expect(plan.updates).toEqual([]);
  });

  it("only requires defaults without a fallback or a feature posting check", () => {
    // Projects and Field Service refuse a charge that needs an unset default.
    const optional = [
      ...Object.keys(DEFAULT_FALLBACKS),
      "projectWorkInProgressAccount",
      "projectExpenseAccount",
      "warrantyExpenseAccount",
      "contractLossProvisionAccount"
    ];
    expect(requiredRoles()).toEqual(
      ACCOUNT_DEFAULT_COLUMNS.filter((role) => !optional.includes(role))
    );
    const plan = planAccountImport(
      customerChart(),
      defaultsFile({
        receivablesAccount: null,
        ...Object.fromEntries(optional.map((role) => [role, null]))
      }),
      context(),
      NONE
    );
    expect(plan.errors).toEqual([
      { code: "default-missing", key: "receivablesAccount" }
    ]);
    expect(plan.roleMoves).toContainEqual({
      role: "scrapAccount",
      toLine: null
    });
  });

  it("rejects a cash flow override when the type implies an income statement account", () => {
    const chart = customerChart();
    chart[7]!.cashFlowCategory = "Operating";
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.errors).toContainEqual({
      code: "cash-flow-on-income-statement",
      line: 9
    });
  });

  it("creates a chart row nobody claimed, and needs its class", () => {
    const chart = [
      ...customerChart(),
      {
        line: 50,
        number: "80000",
        name: "Interest",
        class: null,
        accountType: "Other Expense" as const,
        group: "Operating Expenses"
      },
      {
        line: 51,
        number: "81000",
        name: "Mystery",
        class: null,
        accountType: null,
        group: "Operating Expenses"
      }
    ];
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.creates).toContainEqual(
      expect.objectContaining({
        line: 50,
        class: "Expense",
        accountType: "Other Expense"
      })
    );
    expect(plan.errors).toContainEqual({ code: "missing-class", line: 51 });
  });

  it("creates new groups, and refuses a row under a group of another class", () => {
    const chart = customerChart();
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.groupCreates).toEqual([
      { name: "Cash & Bank", class: "Asset" },
      { name: "Operating Expenses", class: "Expense" }
    ]);
    chart[7] = { ...chart[7]!, group: "Balance Sheet" };
    const bad = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(bad.errors).toContainEqual({
      code: "group-class-mismatch",
      line: chart[7]!.line,
      group: "Balance Sheet"
    });
  });

  it("Migration Clearing must land on an Equity account", () => {
    const chart = customerChart();
    const plan = planAccountImport(
      chart,
      defaultsFile({ migrationClearingAccount: "70000" }),
      context(),
      NONE
    );
    expect(plan.errors).toContainEqual({
      code: "migration-clearing-not-equity",
      line: lineOf(chart, "70000")
    });
  });

  it("keeps a claimed account's type when the row gives none", () => {
    const chart = customerChart().map((r) =>
      r.number === "10000" ? { ...r, accountType: null } : r
    );
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.errors).toEqual([]);
    // 1010 is Asset / Bank: the class comes from it, and so does the type.
    expect(plan.updates.find((u) => u.accountId === "a1010")).toMatchObject({
      class: "Asset",
      accountType: "Bank"
    });
  });

  it("refuses to change the class of a retained account with history", () => {
    const chart: ChartImportRow[] = [
      ...customerChart(),
      {
        line: 50,
        number: "1900",
        name: "Petty Cash",
        class: "Liability",
        accountType: null,
        group: "Liabilities"
      }
    ];
    const plan = planAccountImport(
      chart,
      defaultsFile(),
      context({ usage: { a1900: { historyReferences: 1 } } }),
      NONE
    );
    expect(plan.errors).toContainEqual({
      code: "account-has-history",
      accountId: "a1900"
    });
  });

  it("resets the type when the row moves a claimed account to another class", () => {
    const chart = customerChart().map((r) =>
      r.number === "10000"
        ? {
            ...r,
            class: "Liability" as const,
            accountType: null,
            group: "Liabilities"
          }
        : r
    );
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.updates.find((u) => u.accountId === "a1010")).toMatchObject({
      class: "Liability",
      accountType: "Other Current Liability"
    });
  });

  it.each([
    ["Balance Sheet", false],
    ["Income Statement", true]
  ] as const)(
    "updates Petty Cash on the %s only if the statement is wrong",
    (incomeBalance, changed) => {
      const chart: ChartImportRow[] = [
        ...customerChart(),
        {
          line: 50,
          number: "1900",
          name: "Petty Cash",
          class: "Asset",
          accountType: "Cash",
          group: "Current Assets"
        }
      ];
      const ctx = context();
      ctx.chart = ctx.chart.map((row) =>
        row.id === "a1900" ? { ...row, incomeBalance } : row
      );
      const plan = planAccountImport(chart, defaultsFile(), ctx, NONE);
      expect(plan.claims).toContainEqual({ line: 50, accountId: "a1900" });
      expect(plan.updates.some((u) => u.accountId === "a1900")).toBe(changed);
    }
  );

  it("refuses a row whose type belongs to another class", () => {
    const chart = customerChart().map((r) =>
      r.number === "60000"
        ? { ...r, class: "Asset" as const, group: "Current Assets" }
        : r
    );
    const plan = planAccountImport(chart, defaultsFile(), context(), NONE);
    expect(plan.errors).toContainEqual({
      code: "class-type-mismatch",
      line: lineOf(chart, "60000"),
      class: "Asset",
      accountType: "Expense"
    });
  });

  it("refuses a row under an existing group of another class", () => {
    const chart = customerChart().map((r) =>
      r.number === "15000" ? { ...r, group: "Current Assets" } : r
    );
    expect(
      planAccountImport(chart, defaultsFile(), context(), NONE).errors
    ).toEqual([]);
    const liability = customerChart().map((r) =>
      r.number === "11000"
        ? {
            ...r,
            class: "Liability" as const,
            accountType: "Accounts Payable" as const
          }
        : r
    );
    expect(
      planAccountImport(liability, defaultsFile(), context(), NONE).errors
    ).toContainEqual({
      code: "group-class-mismatch",
      line: lineOf(liability, "11000"),
      group: "Current Assets"
    });
  });

  it("deletes a leaf with no number", () => {
    const ctx = context();
    ctx.chart = [
      ...CHART,
      {
        ...leaf("0", "Unnumbered", "Asset", "ca", "Cash"),
        id: "a-none",
        number: null
      }
    ];
    const plan = planAccountImport(customerChart(), defaultsFile(), ctx, NONE);
    expect(plan.deletes).toContain("a-none");
  });
});
