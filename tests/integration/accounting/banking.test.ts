// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { saveOpeningTrialBalance } from "@carbon/database/accounting-cutover-reads";
import { parseDate } from "@internationalized/date";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import { seedBatch, USER, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  completeBankReconciliation,
  correctBankReconciliationBalance,
  createBankReconciliation,
  deleteBankReconciliation,
  deleteBankStatementImport,
  getBankAccounts,
  getBankReconciliation,
  getBankReconciliations,
  getCutoverReadiness,
  getMigrationClearing,
  getRemovableBankStatementImports,
  importBankStatementFile,
  importBankStatementLines,
  importOpeningUnclearedBankItems,
  matchBankReconciliationLines,
  reopenBankReconciliation,
  unmatchBankReconciliationGroup,
  updateCurrency,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";
import {
  activateAccounting,
  computePeriodReadiness
} from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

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

async function openReconciliation(db: Db, openingStatementBalance = 0) {
  const f = await fixture(db);
  const { ctx, companyId, account, line, sales, today, cutoverDate } = f;
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, { ...account, openingStatementBalance })
  ).unwrap();
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: cutoverDate })
      .where("id", "=", companyId)
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "bankReconciliation",
        name: "Bank Reconciliation",
        prefix: "BR-",
        companyId
      })
      .execute();
    const period = await trx
      .insertInto("accountingPeriod")
      .values({
        startDate: cutoverDate,
        endDate: today,
        status: "Active",
        companyId,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: "RECEIPT",
        accountingPeriodId: period.id,
        companyId,
        sourceType: "Manual",
        status: "Posted",
        postingDate: today,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        [
          // The posted sum rounds to 100.00. Rounding to five places first gives 100.01.
          { accountId: account.glAccountId, amount: 0.794999 },
          { accountId: account.glAccountId, amount: 99.21 },
          { accountId: sales, amount: 100.004999 }
        ].map((row) => ({
          ...row,
          quantity: 1,
          journalId: journal.id,
          journalLineReference: journal.id,
          companyId
        }))
      )
      .execute();
  });
  const batch = {
    bankAccountId,
    dryRun: false,
    lines: [
      { ...line, amount: 60 },
      { ...line, externalId: "002", amount: 40 }
    ]
  };
  (await importBankStatementLines(ctx, batch)).unwrap();
  const statement = {
    bankAccountId,
    statementDate: today,
    endingStatementBalance: openingStatementBalance + 100
  };
  const { id } = (await createBankReconciliation(ctx, statement)).unwrap();
  const key = { bankAccountId, id };
  const detail = (await getBankReconciliation(ctx, key)).unwrap();
  const group = {
    ...key,
    statementLineIds: detail.statementLines.map((l) => l.id),
    journalLineIds: detail.journalLines.map((l) => l.id)
  };
  return { ...f, batch, key, group, statement, detail };
}

test("a split deposit clears once, can be undone before completion and freezes the statement until reopened", async ({
  db
}) => {
  const { ctx, group, key, detail, batch, statement } =
    await openReconciliation(db);
  expect(detail.journalLines).toHaveLength(2);
  expect(detail.statementLines).toHaveLength(2);
  expect((await completeBankReconciliation(ctx, key)).isErr()).toBe(true);
  expect(
    (
      await matchBankReconciliationLines(ctx, {
        ...group,
        journalLineIds: group.journalLineIds.slice(1)
      })
    ).isErr()
  ).toBe(true);
  const { id: matchId } = (
    await matchBankReconciliationLines(ctx, group)
  ).unwrap();
  expect((await matchBankReconciliationLines(ctx, group)).isErr()).toBe(true);
  expect((await deleteBankReconciliation(ctx, key)).isErr()).toBe(true);
  (await unmatchBankReconciliationGroup(ctx, { ...key, matchId })).unwrap();
  const matched = (await matchBankReconciliationLines(ctx, group)).unwrap();
  const completed = await Promise.all([
    completeBankReconciliation(ctx, key),
    completeBankReconciliation(ctx, key)
  ]);
  expect(completed.filter((x) => x.isOk())).toHaveLength(1);
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary
  ).toMatchObject({ difference: 0, bookVariance: 0, isBalanced: true });
  expect(
    (
      await unmatchBankReconciliationGroup(ctx, { ...key, matchId: matched.id })
    ).isErr()
  ).toBe(true);
  expect((await createBankReconciliation(ctx, statement)).isErr()).toBe(true);
  expect((await importBankStatementLines(ctx, batch)).unwrap().skipped).toBe(2);
  expect(
    (
      await importBankStatementLines(ctx, {
        ...batch,
        lines: [{ ...batch.lines[0]!, externalId: "late" }]
      })
    ).isErr()
  ).toBe(true);
  (await reopenBankReconciliation(ctx, key)).unwrap();
  (
    await unmatchBankReconciliationGroup(ctx, { ...key, matchId: matched.id })
  ).unwrap();
  expect((await deleteBankReconciliation(ctx, key)).isErr()).toBe(true);
});

test("a late deposit on a reopened statement needs an authorized, documented ending balance correction", async ({
  db,
  as
}) => {
  const f = await openReconciliation(db);
  const { ctx, group, key, line, companyId, today } = f;
  const correction = {
    ...key,
    expectedEndingStatementBalance: 100,
    endingStatementBalance: 110,
    statementReference: "Revised statement B",
    reason: "Bank added a late deposit"
  };
  const correct = () => correctBankReconciliationBalance(ctx, correction);
  expect(await correct()).toBeRefused("Rule");
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  (await completeBankReconciliation(ctx, key)).unwrap();
  expect(await correct()).toBeRefused("Rule");
  (await reopenBankReconciliation(ctx, key)).unwrap();
  const journalLineId = await postLateDeposit(db, f, today);
  (
    await importBankStatementLines(ctx, {
      bankAccountId: key.bankAccountId,
      dryRun: false,
      lines: [{ ...line, externalId: "late", amount: 10 }]
    })
  ).unwrap();
  const { statementLines } = (await getBankReconciliation(ctx, key)).unwrap();
  (
    await matchBankReconciliationLines(ctx, {
      ...key,
      statementLineIds: statementLines
        .filter((l) => !l.matchId)
        .map((l) => l.id),
      journalLineIds: [journalLineId]
    })
  ).unwrap();
  expect(await completeBankReconciliation(ctx, key)).toBeRefused("Rule");
  const editor = as.employee({
    "accounting.bankReconciliation": ["view", "create", "update"],
    "accounting.companyBankAccounts": ["view"],
    "accounting.journalEntries": ["view"]
  });
  expect(
    await correctBankReconciliationBalance(editor, correction)
  ).toBeRefused("Forbidden");
  for (const invalid of [
    { endingStatementBalance: 100 },
    { endingStatementBalance: 110.005 },
    { statementReference: " " },
    { reason: " " }
  ]) {
    expect(
      await correctBankReconciliationBalance(ctx, { ...correction, ...invalid })
    ).toBeRefused("Validation");
  }
  const attempts = await Promise.all([correct(), correct()]);
  expect(attempts.filter((result) => result.isOk())).toHaveLength(1);
  expect(attempts.find((result) => result.isErr())).toBeRefused("Conflict");
  const { summary } = (await getBankReconciliation(ctx, key)).unwrap();
  expect(summary).toMatchObject({
    endingStatementBalance: 110,
    clearedBalance: 110,
    isBalanced: true
  });
  expect(await completeBankReconciliation(ctx, key)).toBeOk();
  const { notes } = await db
    .selectFrom("bankReconciliation")
    .select("notes")
    .where("companyId", "=", companyId)
    .where("id", "=", key.id)
    .executeTakeFirstOrThrow();
  expect(JSON.parse(notes!)).toMatchObject({
    previousBalance: 100,
    newBalance: 110,
    statementReference: correction.statementReference,
    reason: correction.reason,
    correctedBy: ctx.auditUserId,
    correctedAt: expect.any(String)
  });
  (await reopenBankReconciliation(ctx, key)).unwrap();
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", companyId)
    .where("endDate", "=", today)
    .returning("id")
    .executeTakeFirstOrThrow();
  expect(
    await correctBankReconciliationBalance(ctx, {
      ...correction,
      expectedEndingStatementBalance: 110,
      endingStatementBalance: 120
    })
  ).toBeRefused("Rule");
});

test("a currency edit cannot change the precision of a completed reconciliation", async ({
  db
}) => {
  const { ctx, groupId, group, key } = await openReconciliation(db);
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  (await completeBankReconciliation(ctx, key)).unwrap();
  const { id: currencyId, code } = await db
    .selectFrom("currency")
    .select(["id", "code"])
    .where("companyGroupId", "=", groupId)
    .where("code", "=", "USD")
    .executeTakeFirstOrThrow();
  const edit = (decimalPlaces: number) =>
    updateCurrency(ctx, { currencyId, code, decimalPlaces });
  (await edit(2)).unwrap();
  expect(await edit(3)).toBeRefused("Rule");
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary.isBalanced
  ).toBe(true);
});

test("precision is editable until a register has an opening balance or activity", async ({
  db
}) => {
  const { ctx, groupId, account } = await fixture(db);
  const { id } = (
    await upsertBankAccount(ctx, { ...account, openingStatementBalance: 0 })
  ).unwrap();
  const precision = (decimalPlaces: number) =>
    db
      .updateTable("currency")
      .set({ decimalPlaces })
      .where("companyGroupId", "=", groupId)
      .where("code", "=", "USD")
      .returning("id")
      .executeTakeFirstOrThrow();
  await precision(3);
  (await upsertBankAccount(ctx, { ...account, id })).unwrap();
  await expect(precision(2)).rejects.toMatchObject({
    cause: { constraint: "currency_bank_precision" }
  });
});

test("an inactive bank currency prevents undoing a match or reopening a statement", async ({
  db
}) => {
  const { ctx, groupId, group, key } = await openReconciliation(db);
  const { id: matchId } = (
    await matchBankReconciliationLines(ctx, group)
  ).unwrap();
  const setActive = (active: boolean) =>
    db
      .updateTable("currency")
      .set({ active })
      .where("companyGroupId", "=", groupId)
      .where("code", "=", "USD")
      .execute();
  await setActive(false);
  expect(
    await unmatchBankReconciliationGroup(ctx, { ...key, matchId })
  ).toBeRefused("Validation");
  await setActive(true);
  (await completeBankReconciliation(ctx, key)).unwrap();
  await setActive(false);
  expect(await reopenBankReconciliation(ctx, key)).toBeRefused("Validation");
  expect((await getBankReconciliations(ctx, {})).unwrap()).toMatchObject([
    { status: "Completed" }
  ]);
});

test("Postgres rejects a second open reconciliation even on a different date", async ({
  db
}) => {
  const { ctx, key, companyId, beforeCutover } = await openReconciliation(db);
  const insert = () =>
    db
      .insertInto("bankReconciliation")
      .values({
        companyId,
        bankAccountId: key.bankAccountId,
        statementDate: beforeCutover,
        reconciliationId: "SECOND",
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  await expect(insert()).rejects.toMatchObject({
    kind: "duplicate",
    cause: { constraint: "bankReconciliation_one_open_per_register" }
  });
  (await deleteBankReconciliation(ctx, key)).unwrap();
  await insert();
});

test("discarding an empty draft releases the date without deleting imported transactions", async ({
  db
}) => {
  const { ctx, key, statement, batch } = await openReconciliation(db);
  expect((await getBankReconciliations(ctx, {})).unwrap()).toMatchObject([key]);
  (await deleteBankReconciliation(ctx, key)).unwrap();
  expect((await getBankReconciliations(ctx, {})).unwrap()).toEqual([]);
  (await createBankReconciliation(ctx, statement)).unwrap();
  expect((await importBankStatementLines(ctx, batch)).unwrap().skipped).toBe(2);
});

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

test("OFX import counts real entries once and rejects a truncated file before writing", async ({
  db
}) => {
  const { ctx, account, today, companyId } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, { ...account, accountNumberLast4: "1234" })
  ).unwrap();
  const credit = (n: number) =>
    `<STMTTRN${n === 100 ? " " : ""}><DTPOSTED>${today.replaceAll("-", "")}</DTPOSTED><TRNAMT>${n}</TRNAMT><FITID>${n}</FITID></STMTTRN>`;
  const content = `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKACCTFROM><ACCTID>98761234</ACCTID></BANKACCTFROM><BANKTRANLIST>${credit(5)}<!--${credit(90)}-->${credit(100)}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const file = {
    bankAccountId,
    format: "OFX" as const,
    content,
    dryRun: false
  };
  for (const dryRun of [true, false]) {
    expect(
      await importBankStatementFile(ctx, {
        ...file,
        dryRun,
        content: content.slice(0, -7)
      })
    ).toBeRefused("Validation");
    expect(
      (await importBankStatementFile(ctx, { ...file, dryRun })).unwrap()
        .imported
    ).toBe(2);
  }
  expect((await importBankStatementFile(ctx, file)).unwrap().skipped).toBe(2);
  expect(
    await db
      .selectFrom("bankStatementLine")
      .select("amount")
      .where("companyId", "=", companyId)
      .orderBy("amount")
      .execute()
  ).toEqual([{ amount: 5 }, { amount: 100 }]);
  expect(
    await db
      .selectFrom("bankStatement")
      .select("id")
      .where("companyId", "=", companyId)
      .execute()
  ).toHaveLength(1);
});

test("file preview and import check the selected register even for same-currency statements", async ({
  db
}) => {
  const { ctx, companyId, account, today } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      ...account,
      iban: "DE89370400440532013000",
      accountNumberLast4: "3000"
    })
  ).unwrap();
  const file = {
    bankAccountId,
    format: "CSV" as const,
    csvMapping: {
      dateColumn: "Date",
      dateFormat: "ISO" as const,
      amountColumn: "Amount",
      accountNumberColumn: "Account"
    },
    content: `Date,Amount,Account\n${today},10,****3000`
  };
  expect(
    (await importBankStatementFile(ctx, { ...file, dryRun: true })).unwrap()
  ).toMatchObject({ accountVerification: "last4", imported: 1 });
  expect(
    (
      await importBankStatementFile(ctx, {
        ...file,
        dryRun: true,
        csvMapping: { ...file.csvMapping, accountNumberColumn: undefined },
        content: `Date,Amount\n${today},10`
      })
    ).unwrap()
  ).toMatchObject({ accountVerification: "unverified" });
  for (const dryRun of [true, false]) {
    const wrongLast4 = await importBankStatementFile(ctx, {
      ...file,
      dryRun,
      content: `Date,Amount,Account\n${today},10,****3001`
    });
    expect(wrongLast4).toBeRefused("Validation");
    const wrongIban = await importBankStatementFile(ctx, {
      bankAccountId,
      dryRun,
      format: "OFX",
      content: `<CURDEF>USD<BANKACCTFROM><ACCTID>DE89370400440532023000</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>${today.replaceAll("-", "")}<TRNAMT>10</STMTTRN></BANKTRANLIST>`
    });
    expect(wrongIban).toBeRefused("Validation");
  }
  expect(
    await db
      .selectFrom("bankStatement")
      .select("id")
      .where("companyId", "=", companyId)
      .where("bankAccountId", "=", bankAccountId)
      .execute()
  ).toEqual([]);
  expect(
    (await importBankStatementFile(ctx, { ...file, dryRun: false })).unwrap()
      .imported
  ).toBe(1);
});

test("file preview and import reject duplicate amount headers and pending camt entries", async ({
  db
}) => {
  const { ctx, account, today } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  for (const dryRun of [true, false]) {
    const csv = await importBankStatementFile(ctx, {
      bankAccountId,
      dryRun,
      format: "CSV",
      csvMapping: {
        dateColumn: "Date",
        dateFormat: "ISO",
        amountColumn: "Amount"
      },
      content: `Date,Amount,Amount\n${today},10,-99`
    });
    expect(csv).toBeRefused("Validation");
    const camt = await importBankStatementFile(ctx, {
      bankAccountId,
      dryRun,
      format: "CAMT053",
      content: `<Ntry><Amt Ccy="USD">12</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>${today}</Dt></BookgDt></Ntry>`
    });
    expect(camt).toBeRefused("Validation");
  }
});

test("completion refuses offsetting errors in earlier match groups even when both balances tie", async ({
  db
}) => {
  const { ctx, companyId, key, group } = await openReconciliation(db);
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  // Reproduce two old groups with unequal sides but an unchanged total.
  const { id: matchId } = await db
    .insertInto("bankReconciliationMatch")
    .values({
      companyId,
      bankAccountId: key.bankAccountId,
      bankReconciliationId: key.id,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .updateTable("bankReconciliationMatchJournalLine")
    .set({ matchId })
    .where("companyId", "=", companyId)
    .where("journalLineId", "=", group.journalLineIds[0]!)
    .execute();
  await db
    .updateTable("bankReconciliationMatchStatementLine")
    .set({ matchId })
    .where("companyId", "=", companyId)
    .where("bankStatementLineId", "=", group.statementLineIds[0]!)
    .execute();
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary.isBalanced
  ).toBe(true);
  expect(await completeBankReconciliation(ctx, key)).toBeRefused({
    category: "rule",
    message: expect.stringContaining("match group")
  });
});

test("a zero statement difference cannot hide an opening balance missing from the ledger", async ({
  db
}) => {
  const { ctx, key, group } = await openReconciliation(db, 1);
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary
  ).toMatchObject({ difference: 0, bookVariance: 1, isBalanced: false });
  expect((await completeBankReconciliation(ctx, key)).isErr()).toBe(true);
});

async function postLateDeposit(
  db: Db,
  { companyId, account, sales }: Awaited<ReturnType<typeof openReconciliation>>,
  postingDate: string
) {
  const journal = await db
    .insertInto("journal")
    .values({
      companyId,
      journalEntryId: "PRIOR",
      status: "Posted",
      sourceType: "Manual",
      postingDate,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const [deposit] = await db
    .insertInto("journalLine")
    .values(
      [account.glAccountId, sales].map((accountId) => ({
        companyId,
        journalId: journal.id,
        journalLineReference: journal.id,
        accountId,
        amount: 10,
        quantity: 1
      }))
    )
    .returning("id")
    .execute();
  return deposit!.id;
}

test("a late posting before the register opening blocks close until it is carried forward on the reopened statement", async ({
  db,
  client
}) => {
  const f = await openReconciliation(db);
  const { ctx, group, key, companyId, cutoverDate, today, beforeCutover } = f;
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  (await completeBankReconciliation(ctx, key)).unwrap();
  const check = async () => {
    const empty = { count: 0, amount: 0, error: null };
    const { checks } = await computePeriodReadiness(
      client,
      db,
      companyId,
      cutoverDate,
      today,
      { revenue: empty, lease: empty, depreciation: empty }
    );
    return checks.find(
      (c) => c.autoCheckKey === "bank-reconciliation-complete"
    );
  };
  expect(await check()).toMatchObject({ failing: false });
  const depositId = await postLateDeposit(db, f, beforeCutover);
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary.bookVariance
  ).toBe(-10);
  expect(await check()).toMatchObject({ failing: true, count: 1 });
  (await reopenBankReconciliation(ctx, key)).unwrap();
  (
    await importOpeningUnclearedBankItems(ctx, {
      bankAccountId: key.bankAccountId,
      journalLineIds: [depositId],
      dryRun: false
    })
  ).unwrap();
  (await completeBankReconciliation(ctx, key)).unwrap();
  expect(await check()).toMatchObject({ failing: false });
});

test("501 checks carry forward in one selection when the ledger agrees at currency precision", async ({
  db
}) => {
  const { ctx, key, group, account, sales, companyId, beforeCutover } =
    await openReconciliation(db);
  const journal = await db
    .insertInto("journal")
    .values({
      companyId,
      journalEntryId: "CHECKS",
      status: "Posted",
      sourceType: "Manual",
      postingDate: beforeCutover,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const lines = await db
    .insertInto("journalLine")
    .values(
      // The remaining bank posting is below half a cent. Rounding it first
      // to ledger scale would turn a balanced opening into a one-cent error.
      Array.from({ length: 503 }, (_, i) => ({
        companyId,
        journalId: journal.id,
        journalLineReference: "check-" + i,
        accountId: i === 501 ? sales : account.glAccountId,
        amount: i === 501 ? -501.004999 : i === 502 ? -0.004999 : -1,
        quantity: 1
      }))
    )
    .returning(["id", "accountId", "amount"])
    .execute();
  const journalLineIds = lines
    .filter((l) => l.accountId === account.glAccountId && l.amount === -1)
    .map((l) => l.id);
  expect(
    (
      await importOpeningUnclearedBankItems(ctx, {
        bankAccountId: key.bankAccountId,
        journalLineIds,
        dryRun: false
      })
    ).unwrap()
  ).toMatchObject({ imported: 501 });
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().summary
  ).toMatchObject({
    outstandingChecks: 501,
    bookVariance: 0,
    isBalanced: true
  });
});

test("a feed cannot lock an ineligible opening date before cutover", async ({
  db
}) => {
  const { ctx, account, beforeCutover, line } = await fixture(db);
  const { id } = (
    await upsertBankAccount(ctx, {
      ...account,
      openingStatementDate: beforeCutover.slice(0, 8) + "15"
    })
  ).unwrap();
  const batch = { bankAccountId: id, lines: [line], dryRun: false };
  expect(await importBankStatementLines(ctx, batch)).toBeRefused({
    category: "validation"
  });
  (await upsertBankAccount(ctx, { ...account, id })).unwrap();
  expect((await importBankStatementLines(ctx, batch)).unwrap().imported).toBe(
    1
  );
});

async function twoRegisters(db: Db) {
  const f = await fixture(db);
  const { id: glAccountId } = await db
    .insertInto("account")
    .values({
      name: "Other bank",
      class: "Asset",
      accountType: "Bank",
      incomeBalance: "Balance Sheet",
      companyGroupId: f.groupId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const earlier = parseDate(f.beforeCutover).set({ day: 1 });
  const first = {
    ...f.account,
    openingStatementBalance: 0,
    openingStatementDate: earlier.subtract({ days: 1 }).toString()
  };
  const second = { ...first, name: "Other", glAccountId };
  const feed = (bankAccountId: string, transactionDate: string) =>
    importBankStatementLines(f.ctx, {
      bankAccountId,
      dryRun: false,
      lines: [{ ...f.line, transactionDate }]
    });
  return { ...f, first, second, feed, earlier: earlier.toString() };
}

test("concurrent first feeds cannot lock a company to different cutover dates", async ({
  db
}) => {
  const { ctx, first, second, feed, earlier, beforeCutover, cutoverDate } =
    await twoRegisters(db);
  const one = (await upsertBankAccount(ctx, first)).unwrap();
  const two = (
    await upsertBankAccount(ctx, {
      ...second,
      openingStatementDate: beforeCutover
    })
  ).unwrap();
  const results = await Promise.all([
    feed(one.id, earlier),
    feed(two.id, cutoverDate)
  ]);
  expect(results.filter((result) => result.isOk())).toHaveLength(1);
  const refused = results.find((result) => result.isErr());
  expect(refused).toBeRefused({ category: "validation" });
});

test("two delayed registers can move together but cannot retreat past a covered charge", async ({
  db,
  connect
}) => {
  const {
    ctx,
    companyId,
    groupId,
    first,
    second,
    feed,
    earlier,
    beforeCutover,
    line
  } = await twoRegisters(db);
  const one = (await upsertBankAccount(ctx, first)).unwrap();
  const two = (await upsertBankAccount(ctx, second)).unwrap();
  (await feed(one.id, earlier)).unwrap();
  (await feed(two.id, earlier)).unwrap();
  // Both feeds were set up while their common month end was still eligible.
  await db
    .updateTable("bankAccount")
    .set({
      openingStatementDate: parseDate(earlier)
        .subtract({ months: 4, days: 1 })
        .toString()
    })
    .where("companyId", "=", companyId)
    .execute();
  const other = systemServiceOf(
    { db: await connect(), companyId, userId: USER },
    groupId
  );
  const replacement = {
    openingStatementDate: beforeCutover,
    openingStatementBalance: line.amount
  };
  const results = await Promise.all([
    upsertBankAccount(ctx, { ...first, ...one, ...replacement }),
    upsertBankAccount(other, { ...second, ...two, ...replacement })
  ]);
  for (const result of results) expect(result).toBeOk();
  expect(
    await db
      .selectFrom("bankStatementLine")
      .select("matchStatus")
      .where("companyId", "=", companyId)
      .execute()
  ).toEqual([{ matchStatus: "Excluded" }, { matchStatus: "Excluded" }]);
  // A legacy register with an earlier, valid date cannot reopen the first charge.
  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: second.openingStatementDate })
    .where("companyId", "=", companyId)
    .where("id", "=", two.id)
    .execute();
  expect(await upsertBankAccount(ctx, { ...first, ...one })).toBeRefused(
    "Rule"
  );
});

test("an expired register must align with a feed that already has an eligible opening", async ({
  db
}) => {
  const { ctx, companyId, first, second, feed, earlier, beforeCutover, line } =
    await twoRegisters(db);
  const one = (await upsertBankAccount(ctx, first)).unwrap();
  const two = (await upsertBankAccount(ctx, second)).unwrap();
  (await feed(one.id, earlier)).unwrap();
  (await feed(two.id, earlier)).unwrap();
  await db
    .updateTable("bankAccount")
    .set({
      openingStatementDate: parseDate(earlier)
        .subtract({ months: 4, days: 1 })
        .toString()
    })
    .where("companyId", "=", companyId)
    .where("id", "=", two.id)
    .execute();
  expect(
    await upsertBankAccount(ctx, {
      ...second,
      ...two,
      openingStatementDate: beforeCutover,
      openingStatementBalance: line.amount
    })
  ).toBeRefused("Rule");
  expect(await upsertBankAccount(ctx, { ...second, ...two })).toBeOk();
});

test("conflicting legacy feeds can align their opening dates without hiding or removing a transaction", async ({
  db
}) => {
  const {
    ctx,
    companyId,
    first,
    second,
    feed,
    earlier,
    beforeCutover,
    cutoverDate,
    line
  } = await twoRegisters(db);
  const one = (await upsertBankAccount(ctx, first)).unwrap();
  const two = (await upsertBankAccount(ctx, second)).unwrap();
  (await feed(one.id, earlier)).unwrap();
  // The second register has only a feed-confirmed file, no feed statement.
  (
    await importBankStatementFile(ctx, {
      bankAccountId: two.id,
      dryRun: false,
      format: "CSV",
      csvMapping: {
        dateColumn: "Date",
        amountColumn: "Amount",
        externalIdColumn: "ID",
        dateFormat: "ISO"
      },
      content: `Date,Amount,ID\n${cutoverDate},${line.amount},${line.externalId}`
    })
  ).unwrap();
  expect((await feed(two.id, cutoverDate)).unwrap().skipped).toBe(1);

  // Older feeds accepted a later month end on the second register.
  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: beforeCutover })
    .where("companyId", "=", companyId)
    .where("id", "=", two.id)
    .execute();
  expect(
    await upsertBankAccount(ctx, {
      ...first,
      id: one.id,
      openingStatementDate: beforeCutover
    })
  ).toBeRefused("Rule");
  expect(await upsertBankAccount(ctx, { ...second, id: two.id })).toBeOk();
  expect((await feed(one.id, earlier)).unwrap().skipped).toBe(1);
  expect((await feed(two.id, cutoverDate)).unwrap().skipped).toBe(1);
  expect((await getRemovableBankStatementImports(ctx, {})).unwrap()).toEqual(
    []
  );
  expect(
    (await getCutoverReadiness(ctx, { cutoverDate: earlier })).unwrap()
      .bankOpening.passed
  ).toBe(true);
});

test("a stranded register can correct the opening date without losing or covering feed lines", async ({
  db
}) => {
  const { ctx, companyId, account, beforeCutover, line } = await fixture(db);
  const openingStatementDate = parseDate(beforeCutover)
    .set({ day: 1 })
    .subtract({ days: 1 })
    .toString();
  const { id } = (
    await upsertBankAccount(ctx, { ...account, openingStatementDate })
  ).unwrap();
  const batch = {
    bankAccountId: id,
    lines: [{ ...line, transactionDate: beforeCutover }],
    dryRun: false
  };
  (await importBankStatementLines(ctx, batch)).unwrap();
  // A feed accepted before the eligibility check locked this mid-month opening.
  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: openingStatementDate.slice(0, 8) + "15" })
    .where("companyId", "=", companyId)
    .where("id", "=", id)
    .execute();
  expect(await upsertBankAccount(ctx, { ...account, id })).toBeRefused("Rule");
  (
    await upsertBankAccount(ctx, { ...account, id, openingStatementDate })
  ).unwrap();
  expect((await importBankStatementLines(ctx, batch)).unwrap().skipped).toBe(1);
});

test("opening items cannot lock an impossible cutover and can be reset before activation", async ({
  db
}) => {
  const { ctx, account, beforeCutover } = await fixture(db);
  const midMonth = beforeCutover.slice(0, 8) + "15";
  const { id } = (
    await upsertBankAccount(ctx, { ...account, openingStatementDate: midMonth })
  ).unwrap();
  const batch = {
    bankAccountId: id,
    dryRun: false,
    items: [
      {
        externalId: "check",
        amount: -10,
        transactionDate: midMonth,
        description: "Check"
      }
    ]
  };
  expect(await importOpeningUnclearedBankItems(ctx, batch)).toBeRefused({
    category: "validation"
  });
  (await upsertBankAccount(ctx, { ...account, id })).unwrap();
  (await importOpeningUnclearedBankItems(ctx, batch)).unwrap();
  const reset = { ...batch, items: [], replaceStagedItems: true };
  (
    await importOpeningUnclearedBankItems(ctx, { ...reset, dryRun: true })
  ).unwrap();
  const edit = () =>
    upsertBankAccount(ctx, { ...account, id, openingStatementBalance: 500 });
  expect((await edit()).isErr()).toBe(true);
  (await importOpeningUnclearedBankItems(ctx, reset)).unwrap();
  expect(await edit()).toBeOk();
});

test("a live opening can swap equal checks before the first completion without reposting or changing matched items", async ({
  db,
  client,
  connect
}) => {
  const {
    ctx,
    key,
    group,
    groupId,
    beforeCutover,
    companyId,
    account,
    line,
    sales,
    today
  } = await openReconciliation(db, 200);
  const journal = await db
    .insertInto("journal")
    .values({
      companyId,
      journalEntryId: "PRIOR",
      status: "Posted",
      sourceType: "Manual",
      postingDate: beforeCutover,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // The bank cleared one of two $100 checks. Either one explains the same difference.
  const [opening, check, deposit, other, cleared] = await db
    .insertInto("journalLine")
    .values(
      [300, -100, 40, 140, -100].map((amount, i) => ({
        companyId,
        journalId: journal.id,
        journalLineReference: "prior-" + i,
        accountId: i === 3 ? sales : account.glAccountId,
        amount,
        quantity: 1
      }))
    )
    .returning("id")
    .execute();
  const input = {
    bankAccountId: key.bankAccountId,
    journalLineIds: [check!.id, deposit!.id],
    dryRun: false
  };
  const prior = (
    await getBankReconciliation(ctx, { ...key, openingPage: 1 })
  ).unwrap();
  expect(prior.openingLines.map((l) => l.id).sort()).toEqual(
    [opening!.id, check!.id, deposit!.id, cleared!.id].sort()
  );
  for (const journalLineIds of [
    [other!.id],
    [check!.id],
    [group.journalLineIds[0]!],
    [check!.id, check!.id]
  ]) {
    expect(
      (
        await importOpeningUnclearedBankItems(ctx, { ...input, journalLineIds })
      ).isErr()
    ).toBe(true);
  }
  expect(
    (
      await importOpeningUnclearedBankItems(ctx, { ...input, dryRun: true })
    ).unwrap()
  ).toMatchObject({ imported: 2 });
  expect(
    (await getBankReconciliation(ctx, key)).unwrap().journalLines
  ).toHaveLength(2);
  const expectedJournalLineIds = [cleared!.id, deposit!.id];
  const replacement = { ...input, expectedJournalLineIds };
  (
    await importOpeningUnclearedBankItems(ctx, {
      ...input,
      journalLineIds: expectedJournalLineIds
    })
  ).unwrap();
  expect(
    (
      await importOpeningUnclearedBankItems(ctx, {
        ...replacement,
        dryRun: true
      })
    ).unwrap()
  ).toMatchObject({ imported: 1, skipped: 1 });
  expect(
    await importOpeningUnclearedBankItems(ctx, {
      ...replacement,
      journalLineIds: [check!.id]
    })
  ).toBeRefused({ category: "rule" });
  const editor = callersOf({ db, companyId, groupId }, client).employee({
    "accounting.bankReconciliation": ["view", "create", "update"],
    "accounting.companyBankAccounts": ["view"],
    "accounting.journalEntries": ["view"]
  });
  expect(
    await importOpeningUnclearedBankItems(editor, replacement)
  ).toBeRefused("Forbidden");
  const second = systemServiceOf(
    { db: await connect(), companyId, userId: USER },
    groupId
  );
  const attempts = await Promise.all([
    importOpeningUnclearedBankItems(ctx, replacement),
    importOpeningUnclearedBankItems(second, replacement)
  ]);
  expect(attempts.filter((result) => result.isOk())).toHaveLength(1);
  expect(attempts.find((result) => result.isErr())).toBeRefused("Conflict");
  expect(
    (await importOpeningUnclearedBankItems(ctx, input)).unwrap()
  ).toMatchObject({ imported: 0, skipped: 2 });
  (await matchBankReconciliationLines(ctx, group)).unwrap();
  const detail = (await getBankReconciliation(ctx, key)).unwrap();
  expect(
    (await getBankReconciliation(ctx, { ...key, openingPage: 1 }))
      .unwrap()
      .openingLines.map((l) => l.id)
      .sort()
  ).toEqual([opening!.id, cleared!.id].sort());
  expect(
    detail.journalLines
      .filter((line) => line.canReplaceOpening)
      .map((line) => line.id)
      .sort()
  ).toEqual([...input.journalLineIds].sort());
  expect(detail.journalLines.map((l) => l.id)).not.toContain(opening!.id);
  expect(detail.summary).toMatchObject({
    bookVariance: 0,
    glBookBalanceAtStatementDate: 240,
    isBalanced: true
  });
  (
    await unmatchBankReconciliationGroup(ctx, {
      ...key,
      matchId: detail.statementLines[0]!.matchId!
    })
  ).unwrap();
  (await deleteBankReconciliation(ctx, key)).unwrap();
  (
    await importBankStatementLines(ctx, {
      bankAccountId: key.bankAccountId,
      dryRun: false,
      lines: [{ ...line, amount: -100, externalId: "prior-check" }]
    })
  ).unwrap();
  const next = (
    await createBankReconciliation(ctx, {
      bankAccountId: key.bankAccountId,
      statementDate: today,
      endingStatementBalance: 200
    })
  ).unwrap();
  const nextKey = { ...key, id: next.id };
  const clearing = (await getBankReconciliation(ctx, nextKey)).unwrap();
  (await matchBankReconciliationLines(ctx, { ...group, ...nextKey })).unwrap();
  (
    await matchBankReconciliationLines(ctx, {
      ...nextKey,
      statementLineIds: [
        clearing.statementLines.find((l) => l.amount === -100)!.id
      ],
      journalLineIds: [check!.id]
    })
  ).unwrap();
  const swapBack = {
    ...input,
    journalLineIds: expectedJournalLineIds,
    expectedJournalLineIds: input.journalLineIds
  };
  expect(await importOpeningUnclearedBankItems(ctx, swapBack)).toBeRefused(
    "Conflict"
  );
  (await completeBankReconciliation(ctx, nextKey)).unwrap();
  expect((await importOpeningUnclearedBankItems(ctx, input)).isErr()).toBe(
    true
  );
  (await reopenBankReconciliation(ctx, nextKey)).unwrap();
  const reopened = (await getBankReconciliation(ctx, nextKey)).unwrap();
  const matchId = reopened.journalLines.find(
    (line) => line.id === check!.id
  )!.matchId!;
  (await unmatchBankReconciliationGroup(ctx, { ...nextKey, matchId })).unwrap();
  expect(await importOpeningUnclearedBankItems(ctx, swapBack)).toBeRefused({
    category: "rule"
  });
});

test("cutover splits the trial balance into the statement and outstanding lines exactly once", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { companyId, beforeCutover, cutoverDate, account } = company;
  const ctx = systemServiceOf(company.ctx, company.groupId);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: account("scrap") })
    .where("companyId", "=", companyId)
    .execute();
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      name: "Operating",
      currencyCode: "USD",
      glAccountId: account("bank"),
      openingStatementBalance: 200,
      openingStatementDate: beforeCutover
    })
  ).unwrap();
  const input = {
    bankAccountId,
    dryRun: false,
    items: [
      {
        externalId: "check-7",
        transactionDate: beforeCutover,
        description: "Check",
        checkNumber: "7",
        amount: -100
      },
      {
        externalId: "deposit-8",
        transactionDate: beforeCutover,
        description: "Deposit",
        amount: 40
      }
    ]
  };
  (await importOpeningUnclearedBankItems(ctx, input)).unwrap();
  expect(
    (await importOpeningUnclearedBankItems(ctx, input)).unwrap()
  ).toMatchObject({ imported: 0, skipped: 2 });
  expect(
    (
      await importOpeningUnclearedBankItems(ctx, {
        ...input,
        items: [{ ...input.items[0]!, amount: -50 }]
      })
    ).isErr()
  ).toBe(true);
  const activate = () =>
    invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { companyId, cutoverDate, confirmation: company.companyName },
      activateAccounting
    );
  expect((await activate()).error?.message).toContain(
    "differs from the ledger"
  );
  await saveOpeningTrialBalance(db, {
    companyId,
    cutoverDate,
    userId: USER,
    lines: [
      { accountId: account("bank"), debit: 140, credit: 0 },
      { accountId: account("retained-earnings"), debit: 0, credit: 140 }
    ]
  });
  const { openingJournalId } = unwrap(await activate());
  const lines = await db
    .selectFrom("journalLine")
    .select(["id", "amount"])
    .where("companyId", "=", companyId)
    .where("journalId", "=", openingJournalId!)
    .where("accountId", "=", account("bank"))
    .orderBy("amount")
    .execute();
  expect(lines.map((l) => l.amount)).toEqual([-100, 40, 200]);
  const links = await db
    .selectFrom("accountingCutoverBankItem")
    .select("journalLineId")
    .where("companyId", "=", companyId)
    .orderBy("amount")
    .execute();
  expect(links.map((l) => l.journalLineId)).toEqual(
    lines.slice(0, 2).map((l) => l.id)
  );
  expect(
    await importOpeningUnclearedBankItems(ctx, {
      bankAccountId,
      dryRun: false,
      expectedJournalLineIds: lines.slice(0, 2).map((l) => l.id),
      journalLineIds: []
    })
  ).toBeRefused("Conflict");
  expect(
    await importOpeningUnclearedBankItems(ctx, {
      ...input,
      replaceStagedItems: true,
      items: []
    })
  ).toBeRefused({ category: "rule" });
  expect((await importOpeningUnclearedBankItems(ctx, input)).isErr()).toBe(
    true
  );
});

test("only bank readers see a register and its variance in cutover previews", async ({
  db,
  client
}) => {
  const f = await fixture(db);
  const { id } = (await upsertBankAccount(f.ctx, f.account)).unwrap();
  const callers = callersOf(f, client);
  const input = { cutoverDate: f.cutoverDate };
  const reader = callers.apiKey({
    "accounting.reporting": ["view"],
    "accounting.companyBankAccounts": ["view"],
    "accounting.bankReconciliation": ["view"]
  });
  const full = (await getMigrationClearing(reader, input)).unwrap();
  expect(full.bankOpening.blockers).toMatchObject([
    { bankAccountId: id, bankAccountName: "Operating" }
  ]);
  for (const restricted of [
    callers.apiKey({ "accounting.reporting": ["view"] }),
    callers.apiKey({
      "accounting.reporting": ["view"],
      "accounting.companyBankAccounts": ["view"]
    }),
    callers.employee({ "settings.accounting": ["view"] })
  ]) {
    const readiness = (await getCutoverReadiness(restricted, input)).unwrap();
    const preview = (await getMigrationClearing(restricted, input)).unwrap();
    expect(
      readiness.checks.find((c) => c.key === "bank-opening-tieout")
    ).toMatchObject({ passed: false, items: [] });
    for (const report of [readiness, preview]) {
      expect(report.bankOpening).toMatchObject({ passed: false, blockers: [] });
      expect(JSON.stringify(report)).not.toContain(id);
      expect(JSON.stringify(report)).not.toContain(f.account.name);
    }
  }
});

test("cutover validates a bank register with zero outstanding items against its trial balance", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { companyId, beforeCutover, cutoverDate, account } = company;
  const ctx = systemServiceOf(company.ctx, company.groupId);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: account("scrap") })
    .where("companyId", "=", companyId)
    .execute();
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      name: "Operating",
      currencyCode: "USD",
      glAccountId: account("bank"),
      openingStatementBalance: 200,
      openingStatementDate: beforeCutover
    })
  ).unwrap();
  await saveOpeningTrialBalance(db, {
    companyId,
    cutoverDate,
    userId: USER,
    lines: [
      { accountId: account("bank"), debit: 140, credit: 0 },
      { accountId: account("retained-earnings"), debit: 0, credit: 140 }
    ]
  });
  const activate = () =>
    invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { companyId, cutoverDate, confirmation: company.companyName },
      activateAccounting
    );
  const refused = await activate();
  expect(refused.error?.message).toContain("differs from the ledger by 60");
  expect(
    (
      await db
        .selectFrom("companySettings")
        .select("accountingCutoverDate")
        .where("id", "=", companyId)
        .executeTakeFirstOrThrow()
    ).accountingCutoverDate
  ).toBeNull();

  (
    await upsertBankAccount(ctx, {
      id: bankAccountId,
      name: "Operating",
      currencyCode: "USD",
      glAccountId: account("bank"),
      openingStatementBalance: 140,
      openingStatementDate: beforeCutover
    })
  ).unwrap();
  const { openingJournalId } = unwrap(await activate());
  const lines = await db
    .selectFrom("journalLine")
    .select(["amount", "description", "documentLineReference"])
    .where("companyId", "=", companyId)
    .where("journalId", "=", openingJournalId!)
    .where("accountId", "=", account("bank"))
    .execute();
  expect(lines).toEqual([
    {
      amount: 140,
      description: "Opening Statement Balance",
      documentLineReference: `bank-opening-statement:${bankAccountId}`
    }
  ]);
  expect(
    await db
      .selectFrom("accountingCutoverBankItem")
      .select("id")
      .where("companyId", "=", companyId)
      .execute()
  ).toEqual([]);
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

test("file previews show the dates and signed amounts that will enter the register, and refuse ambiguous ISO dates", async ({
  db
}) => {
  const { ctx, account, today } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  const file = {
    bankAccountId,
    format: "CSV" as const,
    csvMapping: {
      dateColumn: "Date",
      amountColumn: "Amount",
      dateFormat: "ISO" as const,
      amountSignConvention: "inverted" as const
    },
    content: `Date,Amount\n${today},15.52`
  };
  for (const dryRun of [true, false]) {
    expect(
      await importBankStatementFile(ctx, {
        ...file,
        dryRun,
        content: "Date,Amount\n03/04/2026,15.52"
      })
    ).toBeRefused("Validation");
  }
  const result = (
    await importBankStatementFile(ctx, { ...file, dryRun: true })
  ).unwrap();
  expect(result).toMatchObject({
    imported: 1,
    preview: [{ transactionDate: today, amount: -15.52 }]
  });
  (await importBankStatementFile(ctx, { ...file, dryRun: false })).unwrap();
  expect(
    (await getRemovableBankStatementImports(ctx, {})).unwrap()
  ).toMatchObject([
    {
      bankAccountId,
      importedLineCount: 1,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      startDate: today,
      endDate: today,
      amount: -15.52
    }
  ]);
});

test("only one undo can remove an unmatched file and release its transaction IDs for correction", async ({
  db,
  as
}) => {
  const { ctx, account, today } = await fixture(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, account)
  ).unwrap();
  const file = {
    bankAccountId,
    format: "CSV" as const,
    csvMapping: {
      dateColumn: "Date",
      amountColumn: "Amount",
      externalIdColumn: "ID"
    },
    content: `Date,Amount,ID\n${today},10,A\n${today},30,B`,
    dryRun: false
  };
  const imported = (await importBankStatementFile(ctx, file)).unwrap();
  const key = { bankAccountId, bankStatementId: imported.bankStatementId! };
  const corrected = { ...file, content: file.content.replace("10,A", "20,A") };
  expect(await importBankStatementFile(ctx, corrected)).toBeRefused("Conflict");
  expect(await deleteBankStatementImport(as.employee({}), key)).toBeRefused(
    "Forbidden"
  );
  expect(
    await deleteBankStatementImport((await fixture(db)).ctx, key)
  ).toBeRefused("NotFound");
  const attempts = await Promise.all([
    deleteBankStatementImport(ctx, key),
    deleteBankStatementImport(ctx, key)
  ]);
  expect(attempts.filter((result) => result.isOk())).toHaveLength(1);
  expect((await getRemovableBankStatementImports(ctx, {})).unwrap()).toEqual(
    []
  );
  expect(
    (await importBankStatementFile(ctx, corrected)).unwrap()
  ).toMatchObject({
    imported: 2,
    skipped: 0
  });
});

for (const addNewLine of [false, true]) {
  test(`a committed feed protects a CSV transaction from undo ${addNewLine ? "with a new line" : "on replay alone"}`, async ({
    db
  }) => {
    const { ctx, account, line } = await fixture(db);
    const { id: bankAccountId } = (
      await upsertBankAccount(ctx, account)
    ).unwrap();
    const file = (
      await importBankStatementFile(ctx, {
        bankAccountId,
        dryRun: false,
        format: "CSV",
        csvMapping: {
          dateColumn: "Date",
          amountColumn: "Amount",
          externalIdColumn: "ID",
          dateFormat: "ISO"
        },
        content: `Date,Amount,ID\n${line.transactionDate},${line.amount},${line.externalId}`
      })
    ).unwrap();
    const lines = addNewLine ? [line, { ...line, externalId: "002" }] : [line];
    const feed = (dryRun: boolean) =>
      importBankStatementLines(ctx, { bankAccountId, lines, dryRun });
    const removable = async () =>
      (await getRemovableBankStatementImports(ctx, {})).unwrap();
    (await feed(true)).unwrap();
    expect(await removable()).toHaveLength(1);
    expect((await feed(false)).unwrap()).toMatchObject({
      skipped: 1,
      imported: lines.length - 1
    });
    expect(await removable()).toEqual([]);
    expect(
      await deleteBankStatementImport(ctx, {
        bankAccountId,
        bankStatementId: file.bankStatementId!
      })
    ).toBeRefused("Rule");
    expect((await feed(false)).unwrap().skipped).toBe(lines.length);
  });
}

test("undo rejects feeds and keeps every line of a partly matched file", async ({
  db
}) => {
  const { ctx, key, group, today, line } = await openReconciliation(db);
  const { bankAccountId } = key;
  const feed = (
    await importBankStatementLines(ctx, {
      bankAccountId,
      dryRun: false,
      lines: [{ ...line, externalId: "feed" }]
    })
  ).unwrap();
  const undo = (bankStatementId: string) =>
    deleteBankStatementImport(ctx, { bankAccountId, bankStatementId });
  expect((await undo(feed.bankStatementId!)).isErr()).toBe(true);
  const file = {
    bankAccountId,
    dryRun: false,
    format: "CSV" as const,
    csvMapping: { dateColumn: "Date", amountColumn: "Amount" },
    content: `Date,Amount\n${today},100\n${today},20`
  };
  const imported = (await importBankStatementFile(ctx, file)).unwrap();
  const detail = (await getBankReconciliation(ctx, key)).unwrap();
  const statementLineIds = [
    detail.statementLines.find((row) => row.amount === 100)!.id
  ];
  (
    await matchBankReconciliationLines(ctx, { ...group, statementLineIds })
  ).unwrap();
  expect((await getRemovableBankStatementImports(ctx, {})).unwrap()).toEqual(
    []
  );
  expect((await undo(imported.bankStatementId!)).isErr()).toBe(true);
  expect((await importBankStatementFile(ctx, file)).unwrap()).toMatchObject({
    imported: 0,
    skipped: 2
  });
});

test("closing a period after a file upload prevents undo even with a stale preview", async ({
  db
}) => {
  const { ctx, companyId, key, today } = await openReconciliation(db);
  const { bankAccountId } = key;
  const file = {
    bankAccountId,
    dryRun: false,
    format: "CSV" as const,
    csvMapping: { dateColumn: "Date", amountColumn: "Amount" },
    content: `Date,Amount\n${today},25`
  };
  const result = (await importBankStatementFile(ctx, file)).unwrap();
  expect(
    (await getRemovableBankStatementImports(ctx, {})).unwrap()
  ).toHaveLength(1);
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", companyId)
    .where("endDate", "=", today)
    .returning("id")
    .executeTakeFirstOrThrow();
  expect((await getRemovableBankStatementImports(ctx, {})).unwrap()).toEqual(
    []
  );
  expect(
    await deleteBankStatementImport(ctx, {
      bankAccountId,
      bankStatementId: result.bankStatementId!
    })
  ).toBeRefused("Rule");
});
