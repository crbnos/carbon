// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The chart of accounts import against a real database: updates in place,
// merges of Provisional records and posted documents, deletes, the refusal
// after activation, and
// that REFERENCE_POLICY classifies every foreign key to `account`. Skips
// without a local database.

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
import { seed } from "@e2e/helpers/company";
import { type Db, testId } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { type Insertable, type Kysely, sql, type Transaction } from "kysely";
import { describe } from "vitest";
import { applyAccountImport } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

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

  await seed({ db }, async (trx) => {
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

  async function provisionalLine(accountId: string, amount: number) {
    await seed({ db }, async (trx) => {
      const j = await trx
        .insertInto("journal")
        .values({
          journalEntryId: `${prefix}-${crypto.randomUUID().slice(0, 8)}`,
          companyId: companies[0]!,
          status: "Provisional",
          sourceType: "Manual",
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
    await seed({ db }, async (trx) => {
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

  return {
    db,
    groupId,
    companies,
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
    .select(["id", "number", "name", "active"])
    .where("id", "=", id)
    .executeTakeFirst();
}

const withoutClearing = (rows: DefaultImportRow[]) =>
  rows.map((r) =>
    r.key === "migrationClearingAccount" ? { ...r, number: null } : r
  );

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function clearingOf(f: Fixture) {
  const rows = await f.db
    .selectFrom("accountDefault")
    .select("migrationClearingAccount")
    .where("companyId", "in", f.companies)
    .execute();
  return rows.map((r) => r.migrationClearingAccount);
}

async function leafNumbers(f: Fixture) {
  const rows = await f.db
    .selectFrom("account")
    .select("number")
    .where("companyGroupId", "=", f.groupId)
    .where("isGroup", "=", false)
    .execute();
  return rows.map((r) => r.number!).sort();
}

describe("apply-account-import", () => {
  test("updates the accounts behind the defaults and deletes the rest", async ({
    db
  }) => {
    const f = await fixture(db);
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart: customerChart(),
        defaults: defaultsFile(STANDARD, "10000"),
        resolutions: { targets: {} }
      },
      applyAccountImport
    );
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

  test("a blank Migration Clearing keeps the current account", async ({
    db
  }) => {
    const f = await fixture(db);
    const chart = customerChart();
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart,
        defaults: withoutClearing(defaultsFile(STANDARD, "10000")),
        resolutions: { targets: {} }
      },
      applyAccountImport
    );
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("3400"))).toMatchObject({
      number: "3400",
      name: "Migration Clearing"
    });
    expect(await clearingOf(f)).toEqual([f.account("3400"), f.account("3400")]);
    // Every row of the file, and Migration Clearing.
    expect(await leafNumbers(f)).toEqual(
      [...chart.map((r) => r.number), "3400"].sort()
    );
  });

  test("a blank Migration Clearing creates the account for a company without one", async ({
    db
  }) => {
    const f = await fixture(db);
    // As a company from before the account existed: no default, and a 3400
    // of its own that a Provisional journal uses.
    await seed({ db }, async (trx) => {
      await trx
        .updateTable("accountDefault")
        .set({ migrationClearingAccount: null })
        .where("companyId", "in", f.companies)
        .execute();
      await trx
        .updateTable("account")
        .set({ name: "Share Premium" })
        .where("id", "=", f.account("3400"))
        .execute();
    });
    await f.provisionalLine(f.account("3400"), 10);
    const chart = customerChart();
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart,
        defaults: withoutClearing(defaultsFile(STANDARD, "10000")),
        resolutions: { targets: { [f.account("3400")]: chart[2]!.line } }
      },
      applyAccountImport
    );
    expect(result.error).toBeNull();
    const [first, second] = await clearingOf(f);
    expect(first).toBe(second);
    const clearing = await f.db
      .selectFrom("account")
      .select(["number", "name", "class", "accountType", "isGroup"])
      .where("id", "=", first!)
      .executeTakeFirstOrThrow();
    expect(clearing).toEqual({
      number: "3400",
      name: "Migration Clearing",
      class: "Equity",
      accountType: "Equity - No Close",
      isGroup: false
    });
    // The journal line followed the picked row, not the number.
    const lines = await f.db
      .selectFrom("journalLine")
      .select("amount")
      .where("accountId", "=", first!)
      .execute();
    expect(lines).toEqual([]);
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
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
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
      },
      applyAccountImport
    );
    expect(result.error).toBeNull();
    expect((await accountRow(f.db, f.account("1010")))?.number).toBe("1110");
    expect((await accountRow(f.db, f.account("1110")))?.number).toBe("1010");
  });

  test("a merge moves Provisional lines and deletes the source", async ({
    db
  }) => {
    const f = await fixture(db);
    await f.provisionalLine(f.account("4050"), 25);
    const chart = customerChart().filter((r) => r.number !== "40500");
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart,
        defaults: defaultsFile(
          { ...STANDARD, salesShippingRevenueAccount: "40000" },
          "10000"
        ),
        resolutions: { targets: {} }
      },
      applyAccountImport
    );
    expect(result.error).toBeNull();
    expect(await accountRow(f.db, f.account("4050"))).toBeUndefined();
    const lines = await f.db
      .selectFrom("journalLine")
      .select("amount")
      .where("accountId", "=", f.account("4010"))
      .execute();
    expect(lines.map((l) => Number(l.amount))).toEqual([25]);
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
    const refused = await invokePosting(
      f.ctx,
      "apply-account-import",
      input,
      applyAccountImport
    );
    expect(refused.error?.message).toContain(
      "0 error(s) and 1 account(s) that need a replacement"
    );
    expect(await accountRow(f.db, f.account("1900"))).toBeDefined();

    input.resolutions.targets[f.account("1900")] = chart[0]!.line;
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      input,
      applyAccountImport
    );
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
    const refused = await invokePosting(
      f.ctx,
      "apply-account-import",
      input,
      applyAccountImport
    );
    expect(refused.error?.message).toContain(
      "0 error(s) and 1 account(s) that need a replacement"
    );

    input.resolutions.targets[f.account("1900")] = chart[0]!.line;
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      input,
      applyAccountImport
    );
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
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart: customerChart(),
        defaults: defaultsFile(
          {
            ...STANDARD,
            [assetClassKey("Buildings", "assetAccountId")]: "11000"
          },
          "10000"
        ),
        resolutions: { targets: {} }
      },
      applyAccountImport
    );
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
    const result = await invokePosting(
      f.ctx,
      "apply-account-import",
      {
        chart: customerChart(),
        defaults: defaultsFile(STANDARD, "10000"),
        resolutions: { targets: {} }
      },
      applyAccountImport
    );
    expect(result.error?.message).toContain("Accounting is already set up");
    expect((await accountRow(f.db, f.account("1010")))?.number).toBe("1010");
  });

  // Without one, a backup restored into another company keeps the source
  // company's account, and deleting the account leaves the default dangling.
  test("every default account column refuses the delete of its account", async ({
    db
  }) => {
    const { rows } = await sql<{ column: string }>`
      SELECT a.attname AS "column"
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.conrelid = '"accountDefault"'::regclass
        AND c.confrelid = '"account"'::regclass
        AND c.confdeltype IN ('r', 'a') AND c.convalidated`.execute(db);
    const guarded = new Set(rows.map((r) => r.column));
    expect(ACCOUNT_DEFAULT_COLUMNS.filter((c) => !guarded.has(c))).toEqual([]);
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
