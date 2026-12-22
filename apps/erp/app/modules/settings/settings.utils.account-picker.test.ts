// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  accountNameWords,
  providerAccountLabel,
  providerAccountRanker
} from "./settings.utils";

const provider = (
  name: string,
  accountType: string | null = null,
  code: string | null = null,
  accountClass: string | null = null
) => ({ name, code, accountType, accountClass });

const order = (
  chart: ReturnType<typeof provider>[],
  account: {
    name: string;
    number?: string;
    accountType?: string;
    accountClass?: string;
  }
) =>
  providerAccountRanker(chart)({
    name: account.name,
    number: account.number ?? null,
    accountType: account.accountType ?? null,
    accountClass: account.accountClass ?? null
  }).map((entry) => entry.name);

describe("the words an account name is matched on", () => {
  it.each([
    ["Foreign Exchange Losses", "Foreign Exchange Loss"],
    ["Employee Bonuses", "Employee Bonus"],
    ["Taxes", "Tax"],
    ["Utilities", "Utility"],
    ["Expenses", "Expense"],
    ["Warehouses", "Warehouse"],
    ["Exchange Gain or Loss", "Exchange Gain and Loss"],
    ["Accounts Receivable (A/R)", "Accounts Receivable"],
    ["Rounding Account", "Rounding"],
    ["Bank Accounts", "Bank"]
  ])("reads %s and %s as the same words", (a, b) => {
    expect(accountNameWords(a)).toEqual(accountNameWords(b));
  });

  it("tells different words apart", () => {
    expect(accountNameWords("Loss")).not.toEqual(accountNameWords("Lease"));
  });
});

describe("the order of a provider account picker", () => {
  // The picker is a long list in the provider's order; the account the user
  // is looking for should be near the top.
  it("puts the provider account with the most of the name in common first", () => {
    expect(
      order(
        [
          provider("Travel Expenses"),
          provider("Office Equipment"),
          provider("Meals Expense"),
          provider("Office Supplies"),
          provider("Utilities Expense"),
          provider("Checking")
        ],
        { name: "Office Supplies Expense" }
      )
    ).toEqual([
      "Office Supplies",
      "Office Equipment",
      "Travel Expenses",
      "Meals Expense",
      "Utilities Expense",
      "Checking"
    ]);
  });

  it("counts a word many provider accounts carry for less than a rare one", () => {
    expect(
      order(
        [
          provider("Advertising Expense"),
          provider("Bank Charges Expense"),
          provider("Rent or Lease")
        ],
        { name: "Rent Expense" }
      )
    ).toEqual(["Rent or Lease", "Advertising Expense", "Bank Charges Expense"]);
  });

  it("puts the exact name above longer names that share it", () => {
    expect(
      order(
        [
          provider("Sales of Product Income", "Income"),
          provider("Sales Discounts", "Income"),
          provider("Sales", "Income"),
          provider("Services", "Income")
        ],
        { name: "Sales", accountType: "Income" }
      )
    ).toEqual([
      "Sales",
      "Sales Discounts",
      "Sales of Product Income",
      "Services"
    ]);
  });

  // A chart numbered apart from Carbon's shares numbers by chance: the
  // number must not lift an unrelated account above the matching name.
  it("puts the matching name above an unrelated account with the same number", () => {
    expect(
      order(
        [
          provider("Additional Paid-In Capital", "Equity", "3100"),
          provider("Retained Earnings", "Equity", "3200")
        ],
        { name: "Retained Earnings", number: "3100", accountType: "Equity" }
      )
    ).toEqual(["Retained Earnings", "Additional Paid-In Capital"]);
  });

  it("puts the account with the same number first among equally close names", () => {
    expect(
      order(
        [
          provider("Cost of Goods Sold", "Cost of Goods Sold", "5000"),
          provider(
            "Cost of Goods Sold:Product Cost of Sales",
            "Cost of Goods Sold",
            "5010"
          )
        ],
        {
          name: "Cost of Goods Sold - Direct",
          number: "5010",
          accountType: "Cost of Goods Sold"
        }
      )
    ).toEqual([
      "Cost of Goods Sold:Product Cost of Sales",
      "Cost of Goods Sold"
    ]);
  });

  it("puts an account of the same type first when no name is closer", () => {
    expect(
      order(
        [
          provider("Bank Charges", "Expense"),
          provider("Services", "Income"),
          provider("Checking", "Bank")
        ],
        { name: "Sales", accountType: "Income" }
      )
    ).toEqual(["Services", "Bank Charges", "Checking"]);
  });

  it("keeps the provider's order where nothing tells accounts apart", () => {
    expect(
      order(
        [
          provider("Undeposited Funds"),
          provider("Checking"),
          provider("Savings")
        ],
        { name: "Clearing" }
      )
    ).toEqual(["Undeposited Funds", "Checking", "Savings"]);
  });

  // A bank account must not open on an expense that shares the word "Bank".
  it("puts accounts of the same class first, above a closer name of another class", () => {
    expect(
      order(
        [
          provider("Bank Charges", null, null, "EXPENSE"),
          provider("Payroll Expenses", null, null, "EXPENSE"),
          provider("Checking", null, null, "ASSET"),
          provider("Business Bank Account", null, null, "ASSET")
        ],
        { name: "Bank - Cash", accountClass: "Asset" }
      )
    ).toEqual([
      "Business Bank Account",
      "Checking",
      "Bank Charges",
      "Payroll Expenses"
    ]);
  });

  // Providers file some accounts on the other side from Carbon: a rounding
  // account kept as a liability is still the rounding account.
  it("puts an account of the same name first though the provider files it under another class", () => {
    expect(
      order(
        [
          provider("Bank Fees", null, null, "EXPENSE"),
          provider("Office Expenses", null, null, "EXPENSE"),
          provider("Accounts Payable", null, null, "LIABILITY"),
          provider("Rounding", null, null, "LIABILITY")
        ],
        { name: "Rounding Account", accountClass: "Expense" }
      )
    ).toEqual(["Rounding", "Bank Fees", "Office Expenses", "Accounts Payable"]);
  });

  it("puts a provider account with no class below its class and above the others", () => {
    expect(
      order(
        [
          provider("Rent", null, null, "EXPENSE"),
          provider("Sales", null, null, "REVENUE"),
          provider("Suspense"),
          provider("Other Income", null, null, "REVENUE")
        ],
        { name: "Shipping Revenue", accountClass: "Revenue" }
      )
    ).toEqual(["Sales", "Other Income", "Suspense", "Rent"]);
  });
});

describe("how a provider account reads in the picker", () => {
  it("shows the account number before the name, or the name alone", () => {
    expect([
      providerAccountLabel({ code: "6100", name: "Office Supplies" }),
      providerAccountLabel({ code: null, name: "Utilities:Gas" })
    ]).toEqual(["6100 - Office Supplies", "Utilities:Gas"]);
  });

  // QuickBooks accounts without a number were saved with their Id as code.
  it("drops a saved code that is the provider's own id", () => {
    expect(
      providerAccountLabel({ code: "84", name: "Inventory Asset" }, "84")
    ).toBe("Inventory Asset");
  });
});
