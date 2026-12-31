// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { claims, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { defaultAccountValidator } from "~/modules/accounting/accounting.models";
import {
  createAccount,
  createFiscalYearPeriods,
  importChartOfAccounts,
  previewChartOfAccountsImport,
  reopenPeriod,
  reverseJournalEntry,
  saveJournalEntry,
  updateAccount,
  updateDefaultAccounts
} from "~/modules/accounting/accounting.server";
import { accountMoveRefusal } from "~/modules/accounting/accounting.utils";

/** Every accounting page, less the ones named. */
const accountingWithout = (...pages: string[]) => {
  const accounting = claims({ accounting: "all" });
  for (const page of pages) delete accounting[page];
  return accounting;
};

// No handle is reachable: a refusal that reached the database fails the test.
const context = (permissions = accountingWithout()) =>
  testContext({
    actor: { type: "user", role: "employee", userId: "user-1", permissions }
  });

const line = (debit: number, credit: number, accountId = "acc-1") => ({
  accountId,
  debit,
  credit
});

describe("saveJournalEntry", () => {
  it("refuses a line with both a debit and a credit, before saving", async () => {
    const result = await saveJournalEntry(context(), {
      journalEntryId: "je-1",
      postingDate: "2026-10-01",
      lines: [line(10, 0), line(5, 5)]
    });
    expect(result).toBeRefused({
      category: "validation",
      message: "Each line must have either a debit or credit amount"
    });
  });

  it("refuses a line with no account", async () => {
    const result = await saveJournalEntry(context(), {
      journalEntryId: "je-1",
      postingDate: "2026-10-01",
      lines: [line(10, 0, "")]
    });
    expect(result).toBeRefused({
      message: "Each line must have an account"
    });
  });
});

it("refuses a posting account with an incompatible class on create and update", () => {
  const account = {
    name: "Credit Card",
    accountType: "Credit Card",
    incomeBalance: "Balance Sheet",
    class: "Asset",
    consolidatedRate: "Current"
  };
  for (const operation of [createAccount, updateAccount]) {
    const input =
      operation === createAccount ? account : { ...account, id: "acc-1" };
    expect(operation.input.safeParse(input).success).toBe(false);
    expect(
      operation.input.safeParse({ ...input, class: "Liability" }).success
    ).toBe(true);
  }
});

it("accepts null to clear only the six legacy project and service defaults", () => {
  const input = Object.fromEntries(
    Object.keys(defaultAccountValidator.shape).map((key) => [key, key])
  );
  const schema = updateDefaultAccounts.input;
  for (const key of [
    "projectWorkInProgressAccount",
    "contractLossProvisionAccount",
    "projectExpenseAccount",
    "warrantyExpenseAccount",
    "costOfServiceAccount",
    "serviceRevenueAccount"
  ]) {
    const { [key]: _, ...omitted } = input;
    expect(schema.parse(omitted)).toEqual(omitted);
    expect(schema.parse({ ...input, [key]: "" })[key]).toBe("");
    expect(schema.parse({ ...input, [key]: null })[key]).toBe("");
    for (const value of [123, [], {}]) {
      expect(schema.safeParse({ ...input, [key]: value }).success).toBe(false);
    }
  }
  for (const patch of [
    { salesAccount: null },
    { salesAccount: undefined },
    { scrapAccount: null }
  ]) {
    expect(schema.safeParse({ ...input, ...patch }).success).toBe(false);
  }
});

describe("chart of accounts import", () => {
  const input = {
    chart: [
      {
        line: 2,
        number: "1000",
        name: "Cash",
        class: "Asset" as const,
        accountType: null,
        group: "Current Assets"
      }
    ],
    defaults: [{ line: 2, key: "bankCash", number: "1000" }],
    resolutions: { targets: {} }
  };
  const write = {
    ...input,
    dryRun: false as const,
    confirmationToken: "confirmation"
  };

  // The posting rewrites the default accounts and the asset classes as the system.
  it.each([
    "accounting.chartOfAccounts",
    "accounting.defaultAccounts",
    "accounting.assetClasses"
  ])("refuses both preview and apply without %s", async (page) => {
    const ctx = context(accountingWithout(page));
    expect(await previewChartOfAccountsImport(ctx, input)).toBeRefused({
      category: "forbidden"
    });
    expect(await importChartOfAccounts(ctx, write)).toBeRefused({
      category: "forbidden"
    });
  });

  it("admits a role with all three pages", async () => {
    const result = await importChartOfAccounts(context(), write);
    expect(result.isErr() && result.error.category).not.toBe("forbidden");
  });

  it("refuses a write marked dry run or missing its confirmation", () => {
    expect(
      importChartOfAccounts.input.safeParse({ ...write, dryRun: true }).success
    ).toBe(false);
    expect(
      importChartOfAccounts.input.safeParse({ ...input, dryRun: false }).success
    ).toBe(false);
    expect(
      importChartOfAccounts.input.safeParse({
        ...input,
        confirmationToken: "confirmation"
      }).success
    ).toBe(false);
    expect(
      previewChartOfAccountsImport.input.safeParse({ ...input, dryRun: false })
        .success
    ).toBe(false);
  });

  it("cannot assign two accounts to the same chart line", async () => {
    const chart = [
      ...input.chart,
      { ...input.chart[0]!, number: "2000", name: "Other" }
    ];
    expect(
      await previewChartOfAccountsImport(context(), { ...input, chart })
    ).toBeRefused("Validation");
    expect(
      await importChartOfAccounts(context(), { ...write, chart })
    ).toBeRefused("Validation");
  });
});

describe("moving an account", () => {
  // 1000 Assets ⊃ 1100 Current Assets ⊃ 1110 Cash (a leaf)
  const chart = [
    { id: "assets", parentId: null, isGroup: true },
    { id: "current", parentId: "assets", isGroup: true },
    { id: "cash", parentId: "current", isGroup: false }
  ];

  it("refuses to move a group under one of its own accounts", () => {
    expect(accountMoveRefusal(chart, "assets", "current")).toBe(
      "An account cannot move under itself or one of its own accounts"
    );
    expect(accountMoveRefusal(chart, "current", "current")).toBe(
      "An account cannot move under itself or one of its own accounts"
    );
  });

  it("refuses a parent that is not a group, or not in the chart", () => {
    expect(accountMoveRefusal(chart, "current", "cash")).toBe(
      "Choose a group account to move it under"
    );
    expect(accountMoveRefusal(chart, "cash", "elsewhere")).toBe(
      "Choose a group account to move it under"
    );
  });

  it("allows a move under another group", () => {
    expect(accountMoveRefusal(chart, "cash", "assets")).toBeNull();
  });
});

describe("reopenPeriod", () => {
  it("needs Full on accounting periods, which lock and unlock do not", async () => {
    const ctx = context(
      claims({ "accounting.accountingPeriods": ["view", "create", "update"] })
    );
    const result = await reopenPeriod(ctx, { periodId: "period-1" });
    expect(result).toBeRefused({ category: "forbidden" });
  });
});

describe("reverseJournalEntry", () => {
  const journalEntries = (actions: Array<"view" | "create" | "update">) =>
    context({
      "accounting.journalEntries": {
        view: actions.includes("view") ? ["company-1"] : [],
        create: actions.includes("create") ? ["company-1"] : [],
        update: actions.includes("update") ? ["company-1"] : [],
        delete: []
      }
    });

  // The reversal writes as the system, so RLS no longer asks for create on
  // the journal and update on the original: the gate must.
  it("refuses Create on Journal Entries, which cannot mark the original Reversed", async () => {
    const result = await reverseJournalEntry(
      journalEntries(["view", "create"]),
      { id: "journal-1", data: {} }
    );
    expect(result).toBeRefused({ category: "forbidden" });
  });

  it("admits Edit on Journal Entries, which holds create and update", async () => {
    const result = await reverseJournalEntry(
      journalEntries(["view", "create", "update"]),
      { id: "journal-1", data: {} }
    );
    expect(result.isErr() && result.error.category).not.toBe("forbidden");
  });

  it("refuses View on Journal Entries", async () => {
    const result = await reverseJournalEntry(journalEntries(["view"]), {
      id: "journal-1",
      data: {}
    });
    expect(result).toBeRefused({ category: "forbidden" });
  });
});

describe("createFiscalYearPeriods", () => {
  it.each([1999, 2026.5])(
    "refuses fiscal year %s, which the Generate Fiscal Year form refuses",
    async (fiscalYear) => {
      const result = await createFiscalYearPeriods(context(), {
        fiscalYear
      });
      expect(result).toBeRefused({ category: "validation" });
    }
  );
});
