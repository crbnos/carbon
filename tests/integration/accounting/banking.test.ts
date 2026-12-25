// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  getBankAccounts,
  importBankStatementFile,
  importBankStatementLines,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";

async function fixture(db: Db) {
  const f = await createUnbookedCompany(db);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const account = {
    glAccountId: f.account("bank"),
    name: "Operating",
    currencyCode: "USD",
    openingStatementBalance: 100,
    openingStatementDate: f.beforeCutover
  };
  const line = {
    externalId: "001",
    transactionDate: f.today,
    currencyCode: "USD",
    amount: -25.42
  };
  return { ...f, ctx, account, line, sales: f.account("sales") };
}

test("file and API imports share bank IDs, retain repeated fees and never silently skip a malformed row", async ({
  db
}) => {
  const { ctx, account, line } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  const file = {
    bankAccountId,
    dryRun: false,
    format: "CSV" as const,
    csvMapping: {
      dateColumn: "Date",
      amountColumn: "Amount",
      externalIdColumn: "ID",
      dateFormat: "ISO" as const
    },
    content: [
      "Date,Amount,ID",
      [line.transactionDate, line.amount, line.externalId].join(","),
      [line.transactionDate, -5, ""].join(","),
      [line.transactionDate, -5, ""].join(",")
    ].join("\n")
  };
  expect(
    (
      await importBankStatementFile(ctx, {
        ...file,
        content: file.content + "\nINVALID,-10,xyz"
      })
    ).isErr()
  ).toBe(true);
  expect(
    (await importBankStatementFile(ctx, { ...file, dryRun: true })).unwrap()
      .imported
  ).toBe(3);
  expect((await importBankStatementFile(ctx, file)).unwrap().imported).toBe(3);
  expect((await importBankStatementFile(ctx, file)).unwrap().skipped).toBe(3);
  expect(
    (
      await importBankStatementLines(ctx, {
        bankAccountId,
        dryRun: false,
        lines: [line]
      })
    ).unwrap().skipped
  ).toBe(1);
});

test("a register needs a unique active bank leaf in the company's chart and its base currency", async ({
  db
}) => {
  const { ctx, account, sales } = await fixture(db);
  const other = await fixture(db);
  for (const changes of [
    { glAccountId: sales },
    { glAccountId: other.account.glAccountId },
    { openingStatementDate: "2099-12-31" },
    { currencyCode: "EUR" },
    { openingStatementBalance: 0.001 }
  ]) {
    expect(
      (await upsertBankAccount(ctx, { ...account, ...changes })).isErr()
    ).toBe(true);
  }
  const { id } = (await upsertBankAccount(ctx, account)).unwrap();
  expect(
    (await upsertBankAccount(ctx, { ...account, name: "Duplicate" })).isErr()
  ).toBe(true);
  expect(
    (await upsertBankAccount(other.ctx, { ...other.account, id })).isErr()
  ).toBe(true);
  expect((await getBankAccounts(other.ctx, {})).unwrap()).toEqual([]);
  (await upsertBankAccount(ctx, { ...account, id, name: "Payroll" })).unwrap();
  expect((await getBankAccounts(ctx, {})).unwrap()).toMatchObject([
    { id, name: "Payroll" }
  ]);
});

test("overlapping feeds serialize, skip exact replays, and refuse corrections without appending partial batches", async ({
  db
}) => {
  const { ctx, companyId, account, line } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  const batch = { bankAccountId, dryRun: false, lines: [line] };
  const preview = (
    await importBankStatementLines(ctx, { ...batch, dryRun: true })
  ).unwrap();
  expect(preview).toMatchObject({ status: "preview", imported: 1, skipped: 0 });
  const statements = db
    .selectFrom("bankStatement")
    .select("importedLineCount")
    .where("companyId", "=", companyId);
  expect(await statements.execute()).toEqual([]);
  const results = await Promise.all([
    importBankStatementLines(ctx, batch),
    importBankStatementLines(ctx, batch)
  ]);
  expect(results.map((result) => result.unwrap().imported).sort()).toEqual([
    0, 1
  ]);
  const next = { ...line, externalId: "002" };
  const correction = { ...line, amount: -1 };
  for (const lines of [
    [next, correction],
    [line, correction]
  ]) {
    expect(
      (await importBankStatementLines(ctx, { ...batch, lines })).isErr()
    ).toBe(true);
  }
  expect(await statements.execute()).toEqual([{ importedLineCount: 1 }]);
  expect(
    (
      await importBankStatementLines(ctx, { ...batch, lines: [line, next] })
    ).unwrap()
  ).toMatchObject({ imported: 1, skipped: 1 });
  expect(
    (
      await upsertBankAccount(ctx, {
        ...account,
        id: bankAccountId,
        openingStatementBalance: 0
      })
    ).isErr()
  ).toBe(true);
});

test("an import refuses other companies, non-bank IDs, wrong denominations and activity covered by the opening statement", async ({
  db
}) => {
  const { ctx, account, line } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  const other = await fixture(db);
  const batch = { bankAccountId, dryRun: false, lines: [line] };
  expect((await importBankStatementLines(other.ctx, batch)).isErr()).toBe(true);
  for (const changes of [
    { externalId: "NONREF" },
    { amount: 0.001 },
    { currencyCode: "CAD" },
    { transactionDate: account.openingStatementDate }
  ]) {
    expect(
      (
        await importBankStatementLines(ctx, {
          ...batch,
          lines: [{ ...line, ...changes }]
        })
      ).isErr()
    ).toBe(true);
  }
});
