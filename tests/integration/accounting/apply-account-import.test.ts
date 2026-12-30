// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The chart of accounts import against a real database: updates in place,
// merges of Provisional records and posted documents, deletes, the refusal
// after activation, and
// that REFERENCE_POLICY classifies every foreign key to `account`. Skips
// without a local database.

import { toResult } from "@carbon/api/service-fn.server";
import {
  ACCOUNT_DEFAULT_COLUMNS,
  assetClassKey,
  type ChartImportRow,
  type DefaultImportRow,
  FIXED_ASSET_CLASS_COLUMNS,
  REFERENCE_POLICY,
  UNCLASSIFIED_ACCOUNT_REFERENCES
} from "@carbon/database/account-import";
import type { KyselyDatabase } from "@carbon/database/client";
import { insertCompany, newCompany, seedBatch } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, type Kysely, sql, type Transaction } from "kysely";
import { describe } from "vitest";
import {
  importChartOfAccounts,
  moveAccount,
  updateAccount,
  previewChartOfAccountsImport
} from "~/modules/accounting/accounting.server";

const USER = "system";

const LEAVES = [
  ["1010", "Cash", "Asset", "Bank", "assets"],
  ["1110", "Receivables", "Asset", "Accounts Receivable", "assets"],
  ["1900", "Petty Cash", "Asset", "Cash", "assets"],
  ["3400", "Migration Clearing", "Equity", "Equity - No Close", "equity"],
  ["3900", "Retained Earnings", "Equity", "Retained Earnings", "equity"],
  ["4010", "Sales", "Revenue", "Income", "revenue"],
  ["4050", "Shipping Revenue", "Revenue", "Income", "revenue"]
] as const;

const GROUPS = {
  assets: ["Current Assets", "Asset", "Balance Sheet", "bs"],
  equity: ["Equity", "Equity", "Balance Sheet", "bs"],
  revenue: ["Revenue", "Revenue", "Income Statement", "is"]
} as const;

async function fixture(db: Db, { cutover = false } = {}) {
  const prefix = testId();
  const groupId = `${prefix}-group`;
  const companies = [`${prefix}-one`, `${prefix}-two`];
  const account = (number: string) => `${prefix}-${number}`;

  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("companyGroup")
      .values({ id: groupId, name: prefix, createdBy: USER })
      .execute();
    for (const [i, id] of companies.entries()) {
      await trx
        .insertInto("company")
        .values({
          id,
          name: id,
          companyGroupId: groupId,
          baseCurrencyCode: "USD",
          timezone: "America/New_York"
        })
        .execute();
      await trx
        .insertInto("companySettings")
        .values({ id })
        .onConflict((oc) => oc.column("id").doNothing())
        .execute();
      await trx
        .updateTable("companySettings")
        .set({
          accountingCutoverDate: cutover && i === 1 ? "2000-01-01" : null
        })
        .where("id", "=", id)
        .execute();
    }
    await trx
      .insertInto("account")
      .values([
        {
          id: `${prefix}-bs`,
          name: `${prefix} Balance Sheet`,
          isGroup: true,
          isSystem: true,
          incomeBalance: "Balance Sheet",
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: `${prefix}-is`,
          name: `${prefix} Income Statement`,
          isGroup: true,
          isSystem: true,
          incomeBalance: "Income Statement",
          companyGroupId: groupId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("account")
      .values(
        Object.entries(GROUPS).map(([k, [name, cls, incomeBalance, root]]) => ({
          id: `${prefix}-${k}`,
          name,
          isGroup: true,
          class: cls,
          incomeBalance,
          parentId: `${prefix}-${root}`,
          companyGroupId: groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("account")
      .values(
        LEAVES.map(([number, name, cls, type, group]) => ({
          id: account(number),
          number,
          name,
          class: cls,
          accountType: type,
          incomeBalance:
            cls === "Revenue"
              ? ("Income Statement" as const)
              : ("Balance Sheet" as const),
          parentId: `${prefix}-${group}`,
          companyGroupId: groupId,
          createdBy: USER
        }))
      )
      .execute();
    for (const companyId of companies) {
      await trx
        .insertInto("accountDefault")
        .values({
          companyId,
          ...Object.fromEntries(
            ACCOUNT_DEFAULT_COLUMNS.map((column) => [column, account("1010")])
          ),
          receivablesAccount: account("1110"),
          migrationClearingAccount: account("3400"),
          retainedEarningsAccount: account("3900"),
          salesAccount: account("4010"),
          salesShippingRevenueAccount: account("4050")
        } as unknown as Insertable<KyselyDatabase["accountDefault"]>)
        .execute();
    }
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: `${prefix}-buildings`,
        name: "Buildings",
        depreciationMethod: "Straight Line",
        usefulLifeMonths: 120,
        residualValuePercent: 0,
        ...Object.fromEntries(
          FIXED_ASSET_CLASS_COLUMNS.map((column) => [column, account("1010")])
        ),
        companyId: companies[0]!,
        createdBy: USER
      } as unknown as Insertable<KyselyDatabase["fixedAssetClass"]>)
      .execute();
  });

  const ctx = {
    db,
    companyId: companies[0]!,
    userId: USER
  };

  async function provisionalLine(
    accountId: string,
    amount: number,
    sourceType: "Manual" | "Historical" = "Manual"
  ) {
    await seedBatch({ db }, async (trx) => {
      const j = await trx
        .insertInto("journal")
        .values({
          journalEntryId: `${prefix}-${crypto.randomUUID().slice(0, 8)}`,
          companyId: companies[0]!,
          status: "Provisional",
          sourceType,
          postingDate: "2026-01-15",
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("journalLine")
        .values([
          {
            journalId: j.id,
            accountId,
            amount,
            journalLineReference: crypto.randomUUID(),
            companyId: companies[0]!,
            createdBy: USER
          },
          {
            journalId: j.id,
            accountId: account("1010"),
            amount: -amount,
            journalLineReference: crypto.randomUUID(),
            companyId: companies[0]!,
            createdBy: USER
          }
        ])
        .execute();
    });
  }

  /** A posted payment, charge and reimbursement on one account. */
  async function postedDocuments(accountId: string) {
    const supplierId = `${prefix}-supplier`;
    // An employee to reimburse. Its type's group interceptors need the
    // company's root group, which the scratch company does not have.
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("employeeType")
        .values({
          id: `${prefix}-type`,
          name: `${prefix} Type`,
          companyId: companies[0]!
        })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id: USER,
          employeeTypeId: `${prefix}-type`,
          companyId: companies[0]!
        })
        .execute();
    });
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("supplier")
        .values({
          id: supplierId,
          name: `${prefix} Supplier`,
          readableId: `${prefix}-S`,
          companyId: companies[0]!,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("payment")
        .values({
          id: `${prefix}-payment`,
          paymentId: `${prefix}-PAY`,
          paymentType: "Disbursement",
          paymentDate: "2026-01-15",
          currencyCode: "USD",
          totalAmount: 10,
          bankAccount: accountId,
          supplierId,
          status: "Posted",
          companyId: companies[0]!,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("charge")
        .values({
          id: `${prefix}-charge`,
          chargeId: `${prefix}-CHG`,
          cardAccountId: accountId,
          transactionDate: "2026-01-15",
          currencyCode: "USD",
          amount: 10,
          companyId: companies[0]!,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("reimbursement")
        .values({
          id: `${prefix}-reimbursement`,
          reimbursementId: `${prefix}-RMB`,
          employeeId: USER,
          payableAccountId: accountId,
          reimbursementDate: "2026-01-15",
          currencyCode: "USD",
          amount: 10,
          companyId: companies[0]!,
          createdBy: USER
        })
        .execute();
      // Charges and reimbursements are created Draft; their guards let them
      // post.
      const posted = {
        status: "Posted",
        postingDate: "2026-01-15",
        postedAt: "2026-01-15T00:00:00Z",
        postedBy: USER
      } as const;
      await trx
        .updateTable("charge")
        .set(posted)
        .where("id", "=", `${prefix}-charge`)
        .where("companyId", "=", companies[0]!)
        .execute();
      await trx
        .updateTable("reimbursement")
        .set(posted)
        .where("id", "=", `${prefix}-reimbursement`)
        .where("companyId", "=", companies[0]!)
        .execute();
    });
  }

  const service = systemServiceOf(ctx, groupId);
  async function register(number: string, companyId = companies[1]!) {
    return db
      .insertInto("bankAccount")
      .values({
        companyId,
        glAccountId: account(number),
        name: number,
        currencyCode: "USD",
        createdBy: USER
      })
      .returning(["id", "companyId", "glAccountId"])
      .executeTakeFirstOrThrow();
  }

  async function apply(
    input: Parameters<typeof previewChartOfAccountsImport>[1]
  ) {
    const { confirmationToken } = (
      await previewChartOfAccountsImport(service, input)
    ).unwrap();
    return toResult(
      await importChartOfAccounts(service, {
        ...input,
        dryRun: false,
        // Submit even an invalid plan to prove the write checks it independently.
        confirmationToken: confirmationToken ?? "unconfirmed"
      })
    );
  }

  return {
    db,
    groupId,
    companies,
    service,
    register,
    apply,
    account,
    ctx,
    provisionalLine,
    postedDocuments
  };
}

type Trx = Transaction<KyselyDatabase>;

/** The customer's chart. */
function customerChart(
  rows: [string, string, ChartImportRow["class"], string][] = [
    ["10000", "Checking", "Asset", "Current Assets"],
    ["11000", "Accounts Receivable", "Asset", "Current Assets"],
    ["30000", "Opening Balance Equity", "Equity", "Equity"],
    ["39000", "Retained Earnings", "Equity", "Equity"],
    ["40000", "Product Sales", "Revenue", "Revenue"],
    ["40500", "Freight", "Revenue", "Revenue"]
  ]
): ChartImportRow[] {
  return rows.map(([number, name, cls, group], i) => ({
    line: i + 2,
    number,
    name,
    class: cls,
    accountType: null,
    group
  }));
}

/** Every default and class account; unnamed ones go to `fallback`. */
function defaultsFile(
  numbers: Record<string, string>,
  fallback: string
): DefaultImportRow[] {
  const keys = [
    ...ACCOUNT_DEFAULT_COLUMNS,
    ...FIXED_ASSET_CLASS_COLUMNS.map((c) => assetClassKey("Buildings", c))
  ];
  return keys.map((key, i) => ({
    line: i + 2,
    key,
    number: numbers[key] ?? fallback
  }));
}

const STANDARD = {
  receivablesAccount: "11000",
  migrationClearingAccount: "30000",
  retainedEarningsAccount: "39000",
  salesAccount: "40000",
  salesShippingRevenueAccount: "40500"
};

async function accountRow(db: Kysely<KyselyDatabase>, id: string) {
  return db
    .selectFrom("account")
    .select(["id", "number", "name", "active", "cashFlowCategory"])
    .where("id", "=", id)
    .executeTakeFirst();
}

const importRows = () => ({
  chart: customerChart(),
  defaults: defaultsFile(STANDARD, "10000"),
  resolutions: { targets: {} }
});

describe("confirming a chart import", () => {
  test("a sibling's bank register needs a bank leaf on both a retained line and a merge target", async ({
    db
  }) => {
    const f = await fixture(db);
    const { companyId, glAccountId } = await f.register("1900");
    // A different company can use the same GL account as the merge target.
    await f.register("1010", f.ctx.companyId);
    const rows = importRows();
    const kept = {
      ...rows,
      chart: [
        ...rows.chart,
        {
          line: 8,
          number: "1900",
          name: "Deposit",
          class: "Asset" as const,
          accountType: "Other Asset" as const,
          group: "Current Assets"
        }
      ]
    };
    const merge = (line: number) => ({
      ...rows,
      resolutions: { targets: { [glAccountId]: line } }
    });
    for (const [input, line] of [
      [kept, 8],
      [merge(3), 3]
    ] as const) {
      const review = (
        await previewChartOfAccountsImport(f.service, input)
      ).unwrap();
      expect(review.confirmationToken).toBeNull();
      expect(review.errors).toContainEqual({
        code: "invalid-bank-register",
        line
      });
      expect((await f.apply(input)).error).toMatchObject({
        code: "Validation"
      });
    }
    expect((await f.apply(merge(2))).error).toBeNull();
    const bank = await db
      .selectFrom("bankAccount")
      .select("glAccountId")
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    expect(bank.glAccountId).toBe(f.account("1010"));
  });

  test("preview and apply refuse two sibling registers on one GL account", async ({
    db
  }) => {
    const f = await fixture(db);
    const { glAccountId } = await f.register("1900");
    await f.register("1010");
    const input = {
      ...importRows(),
      resolutions: { targets: { [glAccountId]: 2 } }
    };
    const preview = (
      await previewChartOfAccountsImport(f.service, input)
    ).unwrap();
    expect(preview.errors).toEqual([
      { code: "bank-register-conflict", line: 2 }
    ]);
    expect(preview.confirmationToken).toBeNull();
    expect((await f.apply(input)).error).toMatchObject({ code: "Validation" });
  });

  test("a sibling's first statement locks its GL account while a reviewed merge waits", async ({
    db,
    connect
  }) => {
    const f = await fixture(db);
    const { id, companyId, glAccountId } = await f.register("1900");
    const input = {
      ...importRows(),
      resolutions: { targets: { [glAccountId]: 2 } }
    };
    const preview = (
      await previewChartOfAccountsImport(f.service, input)
    ).unwrap();
    const other = await connect();
    const waiter = await backendPid(db);
    let applying: ReturnType<typeof importChartOfAccounts> | undefined;
    await other.transaction().execute(async (trx) => {
      await trx
        .insertInto("bankStatement")
        .values({
          companyId,
          bankAccountId: id,
          startDate: "2026-01-01",
          endDate: "2026-01-31",
          createdBy: USER
        })
        .execute();
      const blocker = await backendPid(trx);
      applying = importChartOfAccounts(f.service, {
        ...input,
        dryRun: false,
        confirmationToken: preview.confirmationToken!
      });
      await waitUntilBlocked(trx, blocker, waiter);
    });
    expect(await applying).toBeRefused("Validation");
    const after = (
      await previewChartOfAccountsImport(f.service, input)
    ).unwrap();
    expect(after.errors).toEqual([
      { code: "bank-register-has-activity", accountId: glAccountId }
    ]);
    expect(after.confirmationToken).toBeNull();
    const bank = await db
      .selectFrom("bankAccount")
      .select("glAccountId")
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(bank.glAccountId).toBe(glAccountId);
  });

  test("chart edits only update non-system accounts in the current group", async ({
    db
  }) => {
    const f = await fixture(db);
    const other = await fixture(db);
    const ctx = operationContext(
      { ...f.ctx, groupId: f.service.company.groupId },
      getTestServiceRoleClient(),
      USER
    );
    const edit = {
      name: "Operating cash",
      number: "1900",
      accountType: "Cash",
      incomeBalance: "Balance Sheet",
      class: "Asset",
      consolidatedRate: "Current"
    } as const;
    for (const id of [other.account("1900"), f.account("bs")]) {
      expect((await updateAccount(ctx, { ...edit, id })).isErr()).toBe(true);
    }
    expect(
      (await updateAccount(ctx, { ...edit, id: f.account("1900") })).isOk()
    ).toBe(true);
  });

  test("ordinary edits cannot invalidate the posting account of an active bank register", async ({
    db
  }) => {
    const f = await fixture(db);
    const { companyId, glAccountId } = await f.register("1900");
    for (const edit of [
      { active: false },
      { isGroup: true },
      { class: "Liability" },
      { accountType: "Credit Card" },
      { accountType: "Inventory" },
      { accountType: null }
    ] as const) {
      await expect(
        db
          .updateTable("account")
          .set(edit)
          .where("id", "=", glAccountId)
          .where("companyGroupId", "=", f.service.company.groupId)
          .execute()
      ).rejects.toMatchObject({ code: "23514" });
    }
    await expect(
      db
        .updateTable("bankAccount")
        .set({ glAccountId: f.account("1110") })
        .where("companyId", "=", companyId)
        .execute()
    ).rejects.toMatchObject({ code: "23514" });
    // An older chart may already have a liability type on an asset.
    await db
      .updateTable("account")
      .set({ accountType: "Credit Card" })
      .where("companyGroupId", "=", f.service.company.groupId)
      .where("id", "=", f.account("1010"))
      .execute();
    await expect(f.register("1010")).rejects.toMatchObject({ code: "23514" });
  });

  test("moving a sibling's linked cash account to Credit Cards cannot reverse its balance", async ({
    db
  }) => {
    const f = await fixture(db);
    const groupId = f.service.company.groupId;
    const { glAccountId: accountId } = await f.register("1900");
    const parentId = f.account("cards");
    await db
      .insertInto("account")
      .values({
        id: parentId,
        name: "Credit Cards",
        class: "Liability",
        accountType: "Credit Card",
        isGroup: true,
        incomeBalance: "Balance Sheet",
        parentId: f.account("bs"),
        companyGroupId: groupId,
        createdBy: USER
      })
      .execute();
    const ctx = operationContext(
      { ...f.ctx, groupId },
      getTestServiceRoleClient(),
      USER
    );
    expect(await moveAccount(ctx, { accountId, parentId })).toBeRefused(
      "Validation"
    );
    const cash = await db
      .selectFrom("account")
      .select(["class", "accountType", "parentId"])
      .where("companyGroupId", "=", groupId)
      .where("id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(cash).toEqual({
      class: "Asset",
      accountType: "Cash",
      parentId: f.account("assets")
    });
  });

  test("preview writes nothing and only its caller can apply its reviewed chart once", async ({
    db
  }) => {
    const f = await fixture(db);
    const rows = importRows();
    const preview = (
      await previewChartOfAccountsImport(f.service, { ...rows, dryRun: true })
    ).unwrap();
    expect(preview).toMatchObject({
      status: "preview",
      errors: [],
      confirmationToken: expect.any(String)
    });
    const input = {
      ...rows,
      dryRun: false as const,
      confirmationToken: preview.confirmationToken!
    };
    const apply = (change: Partial<typeof input>) =>
      importChartOfAccounts(f.service, { ...input, ...change });

    const changed = rows.chart.map((row, i) =>
      i === 0 ? { ...row, name: "New name" } : row
    );
    expect(await apply({ chart: changed })).toBeRefused("StaleConfirmation");
    expect(await apply({ confirmationToken: "edited" })).toBeRefused(
      "StaleConfirmation"
    );
    expect(
      await importChartOfAccounts(f.service.recordedAs("someone-else"), input)
    ).toBeRefused("StaleConfirmation");
    expect((await accountRow(db, f.account("1010")))?.number).toBe("1010");

    expect(await apply({})).toBeOk();
    expect(await apply({})).toBeRefused("StaleConfirmation");
    expect((await accountRow(db, f.account("1010")))?.number).toBe("10000");
  });

  test("cash flow overrides are reviewed, preserved on omission and cleared by null", async ({
    db
  }) => {
    const f = await fixture(db);
    const rows = importRows();
    const id = f.account("1010");
    const preview = (
      await previewChartOfAccountsImport(f.service, rows)
    ).unwrap();
    rows.chart[0]!.cashFlowCategory = "Investing";
    expect(
      await importChartOfAccounts(f.service, {
        ...rows,
        dryRun: false,
        confirmationToken: preview.confirmationToken!
      })
    ).toBeRefused("StaleConfirmation");
    expect((await f.apply(rows)).error).toBeNull();
    expect((await accountRow(db, id))?.cashFlowCategory).toBe("Investing");

    const renamed = importRows();
    renamed.chart[0]!.name = "Checking renamed";
    expect((await f.apply(renamed)).error).toBeNull();
    expect((await accountRow(db, id))?.cashFlowCategory).toBe("Investing");
    renamed.chart[0]!.cashFlowCategory = null;
    expect((await f.apply(renamed)).error).toBeNull();
    expect((await accountRow(db, id))?.cashFlowCategory).toBeNull();
  });

  test("a sibling's default changed during confirmation must be reviewed again", async ({
    db,
    connect
  }) => {
    const f = await fixture(db);
    const rows = importRows();
    const preview = (
      await previewChartOfAccountsImport(f.service, rows)
    ).unwrap();
    const other = await connect();
    const waiter = await backendPid(db);
    let applying: ReturnType<typeof importChartOfAccounts> | undefined;
    await other.transaction().execute(async (trx) => {
      await trx
        .updateTable("accountDefault")
        .set({ projectExpenseAccount: f.account("1110") })
        .where("companyId", "=", f.companies[1]!)
        .execute();
      const blocker = await backendPid(trx);
      applying = importChartOfAccounts(f.service, {
        ...rows,
        dryRun: false,
        confirmationToken: preview.confirmationToken!
      });
      await waitUntilBlocked(trx, blocker, waiter);
    });
    expect(await applying).toBeRefused("StaleConfirmation");
    const sibling = await db
      .selectFrom("accountDefault")
      .select("projectExpenseAccount")
      .where("companyId", "=", f.companies[1]!)
      .executeTakeFirstOrThrow();
    expect(sibling.projectExpenseAccount).toBe(f.account("1110"));
    expect((await accountRow(db, f.account("1010")))?.number).toBe("1010");
  });

  test("CSV previews and JSON applies agree on the same accounts", async ({
    db
  }) => {
    const f = await fixture(db);
    const rows = importRows();
    const csv = {
      chart: [
        "Account Number,Account Name,Class,Group",
        ...rows.chart.map((r) => [r.number, r.name, r.class, r.group].join(","))
      ].join("\n"),
      defaults: [
        "Key,Account Number",
        ...rows.defaults.map((r) => [r.key, r.number].join(","))
      ].join("\n"),
      resolutions: rows.resolutions
    };
    const preview = (
      await previewChartOfAccountsImport(f.service, csv)
    ).unwrap();
    expect(
      await importChartOfAccounts(f.service, {
        ...rows,
        dryRun: false,
        confirmationToken: preview.confirmationToken!
      })
    ).toBeOk();
  });

  test("a merge keeps an unrelated company's pool account with the same row id", async ({
    db
  }) => {
    const f = await fixture(db);
    const sibling = await fixture(db);
    const sharedId = testId();
    const pools = [f, sibling].map(({ ctx }) => ({
      companyId: ctx.companyId,
      id: testId(),
      name: "Overhead",
      poolType: "Overhead" as const,
      sequence: 1,
      baseType: "Direct Labor Dollars" as const,
      createdBy: USER
    }));
    await db.insertInto("indirectPool").values(pools).execute();
    const pooled = (index: number, id: string, accountId: string) => ({
      id,
      companyId: pools[index]!.companyId,
      indirectPoolId: pools[index]!.id,
      accountId,
      role: "Base" as const,
      createdBy: USER
    });
    await db
      .insertInto("indirectPoolAccount")
      .values([
        pooled(0, testId(), f.account("1010")),
        pooled(0, sharedId, f.account("1900")),
        pooled(1, sharedId, sibling.account("1010"))
      ])
      .execute();
    const rows = importRows();
    expect(
      (
        await f.apply({
          ...rows,
          resolutions: { targets: { [f.account("1900")]: rows.chart[0]!.line } }
        })
      ).error
    ).toBeNull();
    expect(
      await db
        .selectFrom("indirectPoolAccount")
        .select("companyId")
        .where("id", "=", sharedId)
        .execute()
    ).toEqual([{ companyId: sibling.ctx.companyId }]);
  });

  test("a 10,000-row chart can be created and updated without exceeding the bind limit", async ({
    db
  }) => {
    const f = await fixture(db);
    const rows = importRows();
    for (let i = rows.chart.length; i < 10_000; i++) {
      rows.chart.push({
        ...rows.chart[0]!,
        line: i + 2,
        number: `X${i}`,
        name: `Site ${i}`
      });
    }
    expect((await f.apply(rows)).data?.counts.created).toBe(9994);
    const chart = rows.chart.map((row) => ({
      ...row,
      name: `New ${row.name}`
    }));
    expect((await f.apply({ ...rows, chart })).data?.counts.updated).toBe(
      10_000
    );
  });
});

describe("apply-account-import", () => {
  test("a group's chart applies when only its elimination entity has no defaults", async ({
    db
  }) => {
    const f = await fixture(db);
    const shell = { ...newCompany(), groupId: f.groupId };
    await seedBatch({ db }, async (trx) => {
      await insertCompany(trx, shell, { joinsGroup: true });
      await trx
        .updateTable("company")
        .set({ isEliminationEntity: true, parentCompanyId: f.ctx.companyId })
        .where("id", "=", shell.companyId)
        .execute();
    });

    expect((await f.apply(importRows())).error).toBeNull();
    const defaults = await db
      .selectFrom("accountDefault")
      .innerJoin("account", "account.id", "accountDefault.salesAccount")
      .select(["companyId", "number"])
      .where("companyId", "in", [...f.companies, shell.companyId])
      .orderBy("companyId")
      .execute();
    expect(defaults).toEqual([
      { companyId: f.companies[0], number: "40000" },
      { companyId: f.companies[1], number: "40000" }
    ]);
  });

  test("a missing operating company's defaults still roll back the chart import", async ({
    db
  }) => {
    const f = await fixture(db);
    await seedBatch({ db }, (trx) =>
      trx
        .deleteFrom("accountDefault")
        .where("companyId", "=", f.companies[1]!)
        .execute()
    );

    expect((await f.apply(importRows())).error).toMatchObject({
      category: "internal"
    });
    expect((await accountRow(db, f.account("1010")))?.number).toBe("1010");
  });

  test("updates the accounts behind the defaults and deletes the rest", async ({
    db
  }) => {
    const f = await fixture(db);
    const result = await f.apply({
      chart: customerChart(),
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: {} }
    });
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("1010"))).toMatchObject({
      number: "10000",
      name: "Checking"
    });
    expect(await accountRow(f.db, f.account("4050"))).toMatchObject({
      number: "40500",
      name: "Freight"
    });
    expect(await accountRow(f.db, f.account("1900"))).toBeUndefined();
    const defaults = await f.db
      .selectFrom("accountDefault")
      .select(["companyId", "receivablesAccount"])
      .where("companyId", "in", f.companies)
      .execute();
    expect(defaults.map((d) => d.receivablesAccount)).toEqual([
      f.account("1110"),
      f.account("1110")
    ]);
  });

  test("an omitted default keeps each company's account and a blank clears it before deletion", async ({
    db
  }) => {
    const f = await fixture(db);
    await db
      .updateTable("accountDefault")
      .set({
        projectWorkInProgressAccount: f.account("1110"),
        projectExpenseAccount: f.account("1900")
      })
      .where("companyId", "=", f.companies[1]!)
      .execute();
    const defaults = defaultsFile(STANDARD, "10000").filter(
      ({ key }) =>
        key !== "projectWorkInProgressAccount" &&
        key !== "projectExpenseAccount"
    );
    const apply = (...provided: DefaultImportRow[]) =>
      f.apply({
        chart: customerChart(),
        defaults: [...defaults, ...provided],
        resolutions: { targets: {} }
      });

    // The sibling alone uses Petty Cash. The new chart would delete it.
    expect((await apply()).error?.message).toContain("1 error(s)");
    const expense = { line: 1000, key: "projectExpenseAccount" };
    const unknown = await apply({ ...expense, number: "UNKNOWN" });
    expect(unknown.error).toMatchObject({ code: "Validation" });
    expect(await accountRow(db, f.account("1900"))).toMatchObject({
      number: "1900"
    });

    expect((await apply({ ...expense, number: null })).error).toBeNull();
    expect(await accountRow(db, f.account("1900"))).toBeUndefined();
    const stored = await db
      .selectFrom("accountDefault")
      .select(["projectWorkInProgressAccount", "projectExpenseAccount"])
      .where("companyId", "in", f.companies)
      .orderBy("companyId")
      .execute();
    expect(stored).toEqual([
      {
        projectWorkInProgressAccount: f.account("1010"),
        projectExpenseAccount: null
      },
      {
        projectWorkInProgressAccount: f.account("1110"),
        projectExpenseAccount: null
      }
    ]);
  });

  test("two accounts may swap numbers", async ({ db }) => {
    const f = await fixture(db);
    const chart = customerChart([
      ["1110", "Cash", "Asset", "Current Assets"],
      ["1010", "Receivables", "Asset", "Current Assets"],
      ["3400", "Migration Clearing", "Equity", "Equity"],
      ["3900", "Retained Earnings", "Equity", "Equity"],
      ["4010", "Sales", "Revenue", "Revenue"],
      ["4050", "Shipping Revenue", "Revenue", "Revenue"]
    ]);
    const result = await f.apply({
      chart,
      defaults: defaultsFile(
        {
          receivablesAccount: "1010",
          migrationClearingAccount: "3400",
          retainedEarningsAccount: "3900",
          salesAccount: "4010",
          salesShippingRevenueAccount: "4050"
        },
        "1110"
      ),
      resolutions: { targets: {} }
    });
    expect(result.error).toBeNull();
    expect((await accountRow(f.db, f.account("1010")))?.number).toBe("1110");
    expect((await accountRow(f.db, f.account("1110")))?.number).toBe("1010");
  });

  test("an import cannot merge Shipping Revenue into Sales", async ({ db }) => {
    const f = await fixture(db);
    const chart = customerChart().filter((r) => r.number !== "40500");
    const result = await f.apply({
      chart,
      defaults: defaultsFile(
        { ...STANDARD, salesShippingRevenueAccount: "40000" },
        "10000"
      ),
      resolutions: { targets: {} }
    });
    expect(result.error?.message).toContain("1 error(s)");
    expect(await accountRow(db, f.account("4050"))).toMatchObject({
      number: "4050",
      name: "Shipping Revenue"
    });
  });

  test("a chart import cannot move a staged historical journal to a different account", async ({
    db
  }) => {
    const f = await fixture(db);
    await f.provisionalLine(f.account("1900"), 25, "Historical");
    const input = {
      chart: customerChart(),
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: { [f.account("1900")]: 3 } }
    };
    const preview = (
      await previewChartOfAccountsImport(f.service, input)
    ).unwrap();
    expect(preview.errors).toContainEqual({
      code: "account-has-history",
      accountId: f.account("1900")
    });
    expect((await f.apply(input)).error).toMatchObject({ code: "Validation" });
  });

  test("a merge moves Provisional lines and deletes the source", async ({
    db
  }) => {
    const f = await fixture(db);
    await db
      .updateTable("accountDefault")
      .set({ bankLocalCurrencyAccount: f.account("1900") })
      .where("companyId", "=", f.ctx.companyId)
      .execute();
    await f.provisionalLine(f.account("1900"), 25);
    const result = await f.apply({
      chart: customerChart(),
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: {} }
    });
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("1900"))).toBeUndefined();
    const lines = await f.db
      .selectFrom("journalLine")
      .select("amount")
      .where("companyId", "=", f.ctx.companyId)
      .where("accountId", "=", f.account("1010"))
      .orderBy("amount")
      .execute();
    expect(lines.map((l) => Number(l.amount))).toEqual([-25, 25]);
  });

  test("an account still in use needs a target, then merges into it", async ({
    db
  }) => {
    const f = await fixture(db);
    await f.provisionalLine(f.account("1900"), 10);
    const chart = customerChart();
    const input = {
      chart,
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: {} as Record<string, number> }
    };
    const refused = await f.apply(input);
    expect(refused.error?.message).toContain(
      "0 error(s) and 1 account(s) that need a replacement"
    );
    expect(await accountRow(f.db, f.account("1900"))).toBeDefined();

    input.resolutions.targets[f.account("1900")] = chart[0]!.line;
    const result = await f.apply(input);
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("1900"))).toBeUndefined();
  });

  test("a merge moves posted documents and their Provisional lines", async ({
    db
  }) => {
    const f = await fixture(db);
    await f.postedDocuments(f.account("1900"));
    await f.provisionalLine(f.account("1900"), 10);
    const chart = customerChart();
    const input = {
      chart,
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: {} as Record<string, number> }
    };
    // Posted documents are movable: the plan asks for a replacement and
    // reports no error (before, they made the account history).
    const refused = await f.apply(input);
    expect(refused.error?.message).toContain(
      "0 error(s) and 1 account(s) that need a replacement"
    );

    input.resolutions.targets[f.account("1900")] = chart[0]!.line;
    const result = await f.apply(input);
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("1900"))).toBeUndefined();
    const payment = await f.db
      .selectFrom("payment")
      .select(["bankAccount", "status"])
      .where("companyId", "=", f.companies[0]!)
      .executeTakeFirstOrThrow();
    expect(payment).toEqual({
      bankAccount: f.account("1010"),
      status: "Posted"
    });
    const charge = await f.db
      .selectFrom("charge")
      .select(["cardAccountId", "status"])
      .where("companyId", "=", f.companies[0]!)
      .executeTakeFirstOrThrow();
    expect(charge).toEqual({
      cardAccountId: f.account("1010"),
      status: "Posted"
    });
    const reimbursement = await f.db
      .selectFrom("reimbursement")
      .select(["payableAccountId", "status"])
      .where("companyId", "=", f.companies[0]!)
      .executeTakeFirstOrThrow();
    expect(reimbursement).toEqual({
      payableAccountId: f.account("1010"),
      status: "Posted"
    });
  });

  test("the posted-document guards accept only the import's account change", async ({
    db
  }) => {
    const f = await fixture(db);
    await f.postedDocuments(f.account("1900"));
    const { companies, account } = f;
    /** Runs one update in a transaction, with or without the import flag. */
    const attempt = (
      update: (trx: Trx) => Promise<unknown>,
      { flag = true, cutover = false } = {}
    ) =>
      db.transaction().execute(async (trx) => {
        if (cutover) {
          await trx
            .updateTable("companySettings")
            .set({ accountingCutoverDate: "2026-01-01" })
            .where("id", "=", companies[0]!)
            .execute();
        }
        if (flag) {
          await sql`SELECT set_config('app.account_import', 'true', true)`.execute(
            trx
          );
        }
        await update(trx);
        // Roll back: each attempt starts from the posted documents.
        throw new Error("rolled back");
      });
    const moveCharge = (trx: Trx) =>
      trx
        .updateTable("charge")
        .set({ cardAccountId: account("1010") })
        .where("companyId", "=", companies[0]!)
        .execute();
    const moveReimbursement = (trx: Trx) =>
      trx
        .updateTable("reimbursement")
        .set({ payableAccountId: account("1010") })
        .where("companyId", "=", companies[0]!)
        .execute();

    // With the flag, the account change passes the guard.
    await expect(attempt(moveCharge)).rejects.toThrow("rolled back");
    await expect(attempt(moveReimbursement)).rejects.toThrow("rolled back");
    // Without it, or once the company has a cutover, it does not.
    await expect(attempt(moveCharge, { flag: false })).rejects.toThrow(
      /cannot transition/
    );
    await expect(attempt(moveReimbursement, { flag: false })).rejects.toThrow(
      /cannot transition/
    );
    await expect(attempt(moveCharge, { cutover: true })).rejects.toThrow(
      /cannot transition/
    );
    // The flag never lets another column change.
    await expect(
      attempt((trx) =>
        trx
          .updateTable("charge")
          .set({ amount: 99 })
          .where("companyId", "=", companies[0]!)
          .execute()
      )
    ).rejects.toThrow(/cannot transition/);
  });

  test("sets the fixed asset class accounts", async ({ db }) => {
    const f = await fixture(db);
    const result = await f.apply({
      chart: customerChart(),
      defaults: defaultsFile(
        {
          ...STANDARD,
          [assetClassKey("Buildings", "assetAccountId")]: "11000"
        },
        "10000"
      ),
      resolutions: { targets: {} }
    });
    expect(result.error).toBeNull();
    const fac = await f.db
      .selectFrom("fixedAssetClass")
      .select(["assetAccountId", "writeOffAccountId"])
      .where("companyId", "=", f.companies[0]!)
      .executeTakeFirstOrThrow();
    expect(fac.assetAccountId).toBe(f.account("1110"));
    expect(fac.writeOffAccountId).toBe(f.account("1010"));
  });

  test("refuses once a company of the group has activated accounting", async ({
    db
  }) => {
    const f = await fixture(db, { cutover: true });
    const result = await f.apply({
      chart: customerChart(),
      defaults: defaultsFile(STANDARD, "10000"),
      resolutions: { targets: {} }
    });
    expect(result.error?.message).toContain("Accounting is already set up");
    expect((await accountRow(f.db, f.account("1010")))?.number).toBe("1010");
  });

  test("REFERENCE_POLICY classifies every foreign key to account", async ({
    db
  }) => {
    const f = await fixture(db);
    const { rows } = await sql<{ table: string; column: string }>`
      SELECT c.conrelid::regclass::text AS "table", a.attname AS "column"
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = '"account"'::regclass`.execute(
      f.db
    );
    const classified = new Set(
      REFERENCE_POLICY.map((r) => `${r.table}.${r.column}`)
    );
    const unclassified = rows
      .map((r) => `${r.table.replaceAll('"', "")}.${r.column}`)
      .filter(
        (ref) =>
          !classified.has(ref) &&
          !UNCLASSIFIED_ACCOUNT_REFERENCES.some(
            (u) => ref === u || ref.startsWith(`${u}.`)
          )
      );
    expect(unclassified).toEqual([]);
  });
});
