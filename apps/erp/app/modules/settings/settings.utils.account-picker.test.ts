// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accountNameWords, providerAccountRanker } from "./settings.utils";

const provider = (
  name: string,
  accountType: string | null = null,
  code: string | null = null
) => ({ name, code, accountType });

const order = (
  chart: ReturnType<typeof provider>[],
  account: { name: string; number?: string; accountType?: string }
) =>
  providerAccountRanker(chart)({
    name: account.name,
    number: account.number ?? null,
    accountType: account.accountType ?? null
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
    ["Accounts Receivable (A/R)", "Accounts Receivable"]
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
});
