// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  AccountDefaultsRow,
  AccountImportContext,
  ChartAccount
} from "@carbon/database/account-import";
import { encodeCsv } from "@carbon/files/csv";
import { describe, expect, it } from "vitest";
import {
  CHART_CSV_COLUMNS,
  chartTemplate,
  defaultAccountsTemplate,
  parseChartCsv,
  parseDefaultsCsv
} from "./accounting.utils";

describe("parseChartCsv", () => {
  it("prefers the exported GL code over a source record ID", () => {
    const csv =
      "Account ID,GL Code,Name,Class,Group\nrow-34,0010,Checking,Asset,Cash";
    expect(parseChartCsv(csv).rows?.[0]?.number).toBe("0010");
  });

  it("reads named account types under Sage-style column headers", () => {
    const csv =
      "Account ID,Account Description,Account Type,Group\n01-Bank,Checking,Bank,Cash";
    expect(parseChartCsv(csv).rows?.[0]).toMatchObject({
      number: "01-Bank",
      accountType: "Bank",
      class: "Asset",
      group: "Cash"
    });
  });

  it("keeps Sage 50 US codes, maps numeric types and skips inactive accounts", () => {
    const csv = [
      "Account ID,Account Description,Account Type,Inactive",
      "0010,Checking,0,False",
      "01-AP.TX,Trade Payables,10,False",
      "3900,Retained Earnings,18,False",
      "OLD,Old Income,21,True"
    ].join("\n");
    expect(parseChartCsv(csv).rows).toEqual([
      {
        line: 2,
        number: "0010",
        name: "Checking",
        class: "Asset",
        accountType: "Cash",
        group: "Cash & Bank"
      },
      {
        line: 3,
        number: "01-AP.TX",
        name: "Trade Payables",
        class: "Liability",
        accountType: "Accounts Payable",
        group: "Payables"
      },
      {
        line: 4,
        number: "3900",
        name: "Retained Earnings",
        class: "Equity",
        accountType: "Retained Earnings",
        group: "Equity"
      }
    ]);
  });

  it("reports an unknown Sage type instead of guessing a class", () => {
    expect(
      parseChartCsv(
        "Account ID,Account Description,Account Type\n010,Unknown,99"
      ).errors
    ).toEqual([{ code: "invalid-class", line: 2, value: "99" }]);
  });

  it("only clears a cash flow override for a blank cell in a supplied column", () => {
    const chart = (extra: string, cell: string) =>
      parseChartCsv(`Number,Name,Group${extra}\n001,Checking,Assets${cell}`);
    expect(chart("", "").rows?.[0]).not.toHaveProperty("cashFlowCategory");
    expect(
      chart(",Cash Flow Category", ",").rows?.[0]?.cashFlowCategory
    ).toBeNull();
    expect(chart(",Cash Flow Category", ",Savings").errors).toEqual([
      { code: "invalid-cash-flow-category", line: 2, value: "Savings" }
    ]);
  });

  it("reads Carbon's own columns", () => {
    const csv = [
      "Number,Name,Class,Type,Group",
      "1200,Accounts Receivable,Asset,Accounts Receivable,Current Assets",
      "4000,Product Sales,revenue,,Revenue"
    ].join("\n");
    expect(parseChartCsv(csv)).toEqual({
      errors: null,
      rows: [
        {
          line: 2,
          number: "1200",
          name: "Accounts Receivable",
          class: "Asset",
          accountType: "Accounts Receivable",
          group: "Current Assets"
        },
        {
          line: 3,
          number: "4000",
          name: "Product Sales",
          class: "Revenue",
          accountType: null,
          group: "Revenue"
        }
      ]
    });
  });

  it("reads an export's column names and a type in the class column", () => {
    const csv = [
      "Account Number,Account Name,Account Type,Detail Type,Parent Grouping",
      "1010,Operating Bank,Bank,Checking,Cash",
      "2000,Trade Payables,Accounts Payable (A/P),,Current Liabilities"
    ].join("\n");
    expect(parseChartCsv(csv).rows).toEqual([
      {
        line: 2,
        number: "1010",
        name: "Operating Bank",
        class: "Asset",
        accountType: "Bank",
        group: "Cash"
      },
      {
        line: 3,
        number: "2000",
        name: "Trade Payables",
        class: "Liability",
        accountType: "Accounts Payable",
        group: "Current Liabilities"
      }
    ]);
  });

  it("leaves out inactive accounts", () => {
    const csv = [
      "Code,Name,Category,Group,Status",
      "1010,Bank,Asset,Cash,Active",
      "1020,Old Bank,Asset,Cash,Inactive"
    ].join("\n");
    expect(parseChartCsv(csv).rows?.map((row) => row.number)).toEqual(["1010"]);
  });

  it("skips blank and comma-only rows, and names the real line", () => {
    const csv = [
      "Number,Name,Class,Group",
      "1010,Bank,Asset,Cash",
      ",,,",
      "",
      "1020,,Asset,Cash"
    ].join("\n");
    expect(parseChartCsv(csv).errors).toEqual([
      { code: "missing-name", line: 5 }
    ]);
  });

  it("refuses an empty file and a file with only a header", () => {
    expect(parseChartCsv("").errors).toEqual([{ code: "empty-file" }]);
    expect(parseChartCsv("Number,Name,Group").errors).toEqual([
      { code: "empty-file" }
    ]);
  });

  it("refuses a shifted group when an account name has an unquoted comma", () => {
    const csv = "Number,Name,Group\n0100,Plant, East,Property";
    expect(parseChartCsv(csv).errors).toEqual([
      { code: "wrong-column-count", line: 2 }
    ]);
  });

  it("names the columns it cannot find", () => {
    expect(parseChartCsv("Number,Description\n1,Cash").errors).toEqual([
      { code: "missing-columns", columns: ["Group"] }
    ]);
  });

  it("reports every bad row with its line", () => {
    const csv = [
      "Number,Name,Class,Group",
      ",Cash,Asset,Cash",
      "1100,,Asset,",
      "1200,Receivables,Furniture,Current Assets"
    ].join("\n");
    expect(parseChartCsv(csv).errors).toEqual([
      { code: "missing-number", line: 2 },
      { code: "missing-name", line: 3 },
      { code: "missing-group", line: 3 },
      { code: "invalid-class", line: 4, value: "Furniture" }
    ]);
  });
});

describe("parseDefaultsCsv", () => {
  it("only an explicit blank account number clears a default", () => {
    const csv = "Key,Account Number\nwarrantyExpenseAccount";
    expect(parseDefaultsCsv(csv)).toEqual({
      rows: null,
      errors: [{ code: "wrong-column-count", line: 2 }]
    });
    expect(parseDefaultsCsv(csv + ",").rows).toEqual([
      { line: 2, key: "warrantyExpenseAccount", number: null }
    ]);
  });

  it("refuses two account number columns instead of picking the blank one", () => {
    const csv =
      "Key,Account Number,account number\nwarrantyExpenseAccount,,0010";
    expect(parseDefaultsCsv(csv).errors).toEqual([
      { code: "duplicate-column" }
    ]);
  });

  it("takes the label when the file has no key column", () => {
    const csv = ["Default,Account Number", "Receivables,1200"].join("\n");
    expect(parseDefaultsCsv(csv).rows).toEqual([
      { line: 2, key: "Receivables", number: "1200" }
    ]);
  });

  it("refuses a file without the account number column", () => {
    expect(parseDefaultsCsv("Key,Number\nreceivablesAccount,1").errors).toEqual(
      [{ code: "missing-columns", columns: ["Account Number"] }]
    );
  });

  it("refuses a row with no key", () => {
    expect(parseDefaultsCsv("Key,Account Number\n,1200").errors).toEqual([
      { code: "missing-key", line: 2 }
    ]);
  });
});

describe("defaultAccountsTemplate", () => {
  const account = (id: string, number: string, name: string): ChartAccount => ({
    id,
    number,
    name,
    class: "Asset",
    accountType: "Other Current Asset",
    incomeBalance: "Balance Sheet",
    parentId: null,
    isGroup: false,
    isSystem: false,
    active: true
  });
  const classAccounts = (accountId: string) => ({
    assetAccountId: accountId,
    accumulatedDepreciationAccountId: accountId,
    depreciationExpenseAccountId: accountId,
    writeOffAccountId: accountId,
    writeDownAccountId: accountId,
    lossOnDisposalAccountId: accountId,
    gainOnDisposalAccountId: accountId
  });
  const ctx: AccountImportContext = {
    chart: [
      account("a1", "1110", "Receivables"),
      account("a2", "1500", "PP&E")
    ],
    companies: [
      { id: "c1", name: "Parent", hasCutover: false },
      { id: "c2", name: "Child", hasCutover: false }
    ],
    defaultsByCompany: {
      c1: { receivablesAccount: "a1" } as AccountDefaultsRow
    },
    fixedAssetClasses: [
      {
        id: "f2",
        companyId: "c2",
        name: "Vehicles",
        accounts: classAccounts("a1")
      },
      {
        id: "f1",
        companyId: "c1",
        name: "Vehicles",
        accounts: classAccounts("a2")
      }
    ],
    usage: {},
    importingCompanyId: "c1"
  };

  it("names the current account of each default, the number left blank", () => {
    const rows = defaultAccountsTemplate(ctx);
    expect(rows.find((row) => row.Key === "receivablesAccount")).toEqual({
      Key: "receivablesAccount",
      Default: "Receivables",
      Required: "Yes",
      "Current Account": "1110 Receivables",
      "Account Number": ""
    });
  });

  it("marks project and warranty defaults optional while keeping both revenue accounts required", () => {
    const roles = Object.fromEntries(
      defaultAccountsTemplate(ctx).map((row) => [row.Key, row.Required])
    );
    expect(roles).toMatchObject({
      projectWorkInProgressAccount: "No",
      projectExpenseAccount: "No",
      warrantyExpenseAccount: "No",
      contractLossProvisionAccount: "No",
      salesAccount: "Yes",
      salesShippingRevenueAccount: "Yes"
    });
  });

  it("lists each class name once, with the importing company's accounts", () => {
    const classRows = defaultAccountsTemplate(ctx).filter((row) =>
      row.Key.startsWith("asset-class:")
    );
    expect(classRows).toHaveLength(7);
    expect(classRows[0]).toEqual({
      Key: "asset-class:Vehicles:assetAccountId",
      Default: "Vehicles – Asset",
      Required: "Yes",
      "Current Account": "1500 PP&E",
      "Account Number": ""
    });
  });
});

describe("chartTemplate", () => {
  const account = (
    id: string,
    number: string,
    name: string,
    extra: Partial<ChartAccount> = {}
  ): ChartAccount => ({
    id,
    number,
    name,
    class: "Asset",
    accountType: "Bank",
    incomeBalance: "Balance Sheet",
    parentId: "g1",
    isGroup: false,
    isSystem: false,
    active: true,
    ...extra
  });
  const ctx: AccountImportContext = {
    chart: [
      account("a2", "1110", "Receivables", {
        accountType: "Accounts Receivable"
      }),
      account("g1", "1000", "Current Assets", {
        isGroup: true,
        parentId: null
      }),
      account("a1", "1020", "Checking", { cashFlowCategory: "Investing" }),
      account("a3", "1030", "Old Bank", { active: false })
    ],
    companies: [{ id: "c1", name: "Parent", hasCutover: false }],
    defaultsByCompany: {},
    fixedAssetClasses: [],
    usage: {},
    importingCompanyId: "c1"
  };

  it("reads back through the chart parser", () => {
    const csv = encodeCsv(chartTemplate(ctx), {
      fields: [...CHART_CSV_COLUMNS]
    });
    const parsed = parseChartCsv(csv);
    expect(parsed.errors).toBeNull();
    expect(parsed.rows?.map((r) => r.cashFlowCategory)).toEqual([
      "Investing",
      null
    ]);
    expect(parsed.rows?.map((r) => [r.number, r.class, r.accountType])).toEqual(
      [
        ["1020", "Asset", "Bank"],
        ["1110", "Asset", "Accounts Receivable"]
      ]
    );
  });
});
