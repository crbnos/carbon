// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  mapTrialBalanceAccounts,
  parseTrialBalanceAmount,
  parseTrialBalanceCsv
} from "./accounting.utils";

const csv = (...lines: string[]) =>
  ["accountNumber,debit,credit", ...lines].join("\n");

describe("parseTrialBalanceAmount", () => {
  it("refuses a decimal outside the range of finite amounts", () => {
    expect(parseTrialBalanceAmount("1".repeat(310))).toEqual({
      error: "invalid-amount"
    });
  });

  it("reads empty as zero and plain decimals as written", () => {
    expect(parseTrialBalanceAmount("")).toEqual({ amount: 0 });
    expect(parseTrialBalanceAmount(undefined)).toEqual({ amount: 0 });
    expect(parseTrialBalanceAmount(" 1234.56 ")).toEqual({ amount: 1234.56 });
    expect(parseTrialBalanceAmount("0")).toEqual({ amount: 0 });
    expect(parseTrialBalanceAmount(".5")).toEqual({ amount: 0.5 });
  });
});

describe("parseTrialBalanceCsv", () => {
  it.each(["", csv(), csv("", ",,")])(
    "refuses a trial balance file with no rows (%j)",
    (file) => {
      expect(parseTrialBalanceCsv(file)).toEqual({
        rows: null,
        errors: [{ code: "empty-file" }]
      });
    }
  );

  it.each(["0010,100", "0010,1,234.56,"])(
    "rejects a row with a missing or extra cell (%s)",
    (row) => {
      expect(parseTrialBalanceCsv(csv("2000,,100", "", row))).toEqual({
        rows: null,
        errors: [{ code: "wrong-column-count", line: 4 }]
      });
    }
  );

  it("refuses an unclosed quote even when the amount looks valid", () => {
    expect(parseTrialBalanceCsv(csv('1000,,"123')).errors).toEqual([
      { code: "unreadable-file" }
    ]);
  });

  it("matches reordered columns and keeps an explicit zero", () => {
    expect(
      parseTrialBalanceCsv("credit,accountNumber,debit\n,0010,0").rows
    ).toEqual([{ line: 2, accountNumber: "0010", debit: 0, credit: 0 }]);
  });

  it("refuses two spellings of the same GL code", () => {
    expect(
      parseTrialBalanceCsv(csv("01-AP.TX,5,", "01-ap.tx,,5")).errors
    ).toEqual([
      {
        code: "duplicate-account",
        line: 3,
        firstLine: 2,
        accountNumber: "01-ap.tx"
      }
    ]);
  });

  it("reads every row", () => {
    expect(parseTrialBalanceCsv(csv("1000,500.25,", "2000,,500.25"))).toEqual({
      rows: [
        { line: 2, accountNumber: "1000", debit: 500.25, credit: 0 },
        { line: 3, accountNumber: "2000", debit: 0, credit: 500.25 }
      ],
      errors: null
    });
  });

  it("names the missing columns", () => {
    expect(parseTrialBalanceCsv("account,debit\n1000,5")).toEqual({
      rows: null,
      errors: [
        { code: "missing-columns", columns: ["accountNumber", "credit"] }
      ]
    });
  });

  it("refuses a European amount rather than reading 1.234,56 as 1.23456", () => {
    const result = parseTrialBalanceCsv(csv('1000,"1.234,56",'));
    expect(result).toEqual({
      rows: null,
      errors: [
        {
          code: "ambiguous-amount",
          line: 2,
          accountNumber: "1000",
          column: "debit",
          value: "1.234,56"
        }
      ]
    });
  });

  it("refuses an account on two rows instead of summing them", () => {
    expect(parseTrialBalanceCsv(csv("1000,5,", "2000,,5", "1000,1,"))).toEqual({
      rows: null,
      errors: [
        {
          code: "duplicate-account",
          line: 4,
          firstLine: 2,
          accountNumber: "1000"
        }
      ]
    });
  });

  it("collects every error in file order", () => {
    expect(parseTrialBalanceCsv(csv(",5,", "1000,abc,-1"))).toEqual({
      rows: null,
      errors: [
        { code: "missing-account-number", line: 2 },
        {
          code: "invalid-amount",
          line: 3,
          accountNumber: "1000",
          column: "debit",
          value: "abc"
        },
        {
          code: "invalid-amount",
          line: 3,
          accountNumber: "1000",
          column: "credit",
          value: "-1"
        }
      ]
    });
  });
});

describe("mapTrialBalanceAccounts", () => {
  it("matches codes as the chart does and keeps leading zeros significant", () => {
    const rows = parseTrialBalanceCsv(csv("0010,125,", "01-ap.tx,,125")).rows!;
    expect(
      mapTrialBalanceAccounts(
        rows,
        new Map([
          ["10", "other"],
          ["0010", "cash"],
          ["01-AP.TX", "payable"]
        ])
      )
    ).toEqual({
      errors: null,
      lines: [
        { accountId: "cash", debit: 125, credit: 0 },
        { accountId: "payable", debit: 0, credit: 125 }
      ]
    });
  });

  it("refuses case collisions in the destination chart", () => {
    const rows = parseTrialBalanceCsv(csv("A-10,125,")).rows!;
    expect(
      mapTrialBalanceAccounts(
        rows,
        new Map([
          ["A-10", "one"],
          ["a-10", "two"]
        ])
      ).errors
    ).toEqual([{ code: "ambiguous-account", accountNumber: "A-10" }]);
  });

  const accounts = new Map([
    ["1000", "acct_cash"],
    ["2000", "acct_ap"]
  ]);

  it("maps each row to its account and drops empty rows", () => {
    expect(
      mapTrialBalanceAccounts(
        [
          { line: 2, accountNumber: "1000", debit: 5, credit: 0 },
          { line: 3, accountNumber: "2000", debit: 0, credit: 0 }
        ],
        accounts
      )
    ).toEqual({
      lines: [{ accountId: "acct_cash", debit: 5, credit: 0 }],
      errors: null
    });
  });

  it("names every account number with no active posting account", () => {
    expect(
      mapTrialBalanceAccounts(
        [
          { line: 2, accountNumber: "1000", debit: 5, credit: 0 },
          { line: 3, accountNumber: "9999", debit: 0, credit: 5 },
          { line: 4, accountNumber: "8888", debit: 0, credit: 0 }
        ],
        accounts
      )
    ).toEqual({
      lines: null,
      errors: [
        { code: "unknown-account", accountNumber: "9999" },
        { code: "unknown-account", accountNumber: "8888" }
      ]
    });
  });
});
