// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accountNameWords, providerAccountRanker } from "./settings.utils";

const provider = (name: string, accountType: string | null = null) => ({
  name,
  accountType
});

const order = (
  chart: ReturnType<typeof provider>[],
  name: string,
  accountType: string | null = null
) => providerAccountRanker(chart)({ name, accountType }).map((a) => a.name);

describe("the words an account name is matched on", () => {
  it("reads plurals as singular and drops filler words", () => {
    expect([...accountNameWords("Cost of Goods Sold")]).toEqual([
      "cost",
      "good",
      "sold"
    ]);
    expect([...accountNameWords("Accounts Receivable (A/R)")]).toEqual([
      "account",
      "receivable"
    ]);
    expect([...accountNameWords("Utilities & Taxes")]).toEqual([
      "utility",
      "tax"
    ]);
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
        "Office Supplies Expense"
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
        "Rent Expense"
      )
    ).toEqual(["Rent or Lease", "Advertising Expense", "Bank Charges Expense"]);
  });

  it("puts an account of the same type first when no name is closer", () => {
    expect(
      order(
        [
          provider("Bank Charges", "Expense"),
          provider("Services", "Income"),
          provider("Checking", "Bank")
        ],
        "Sales",
        "Income"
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
        "Clearing",
        null
      )
    ).toEqual(["Undeposited Funds", "Checking", "Savings"]);
  });
});
