// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Opening control assertions (M1) and bank opening tie-out (M6) regressions
// against the live database.

import {
  applyCarbonToOpeningTrialBalance,
  getMigrationClearing,
  saveOpeningTrialBalance,
  setCutoverItemCost
} from "@carbon/database/accounting-cutover-reads";
import {
  createUnbookedCompany,
  glBalance,
  moveBeforeCutover,
  pay,
  postServiceInvoice,
  receiveFiveParts
} from "@tests/helpers/accounting-activation";
import { seedBatch, USER, unwrap } from "@tests/helpers/company";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  importOpeningUnclearedBankItems,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";
import {
  activateAccounting,
  getActivationOpeningValidation
} from "~/modules/accounting/accounting.service";
import { postPayment } from "~/modules/invoicing/invoicing.service";
import { updateCompanyWithBaseCurrencyChange } from "~/modules/settings/settings.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function setRequiredScrapDefault(
  f: Awaited<ReturnType<typeof createUnbookedCompany>>
) {
  await f.db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
}

function attemptActivate(f: Awaited<ReturnType<typeof createUnbookedCompany>>) {
  return invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
}

async function cutoverStamp(
  f: Awaited<ReturnType<typeof createUnbookedCompany>>
) {
  return (
    await f.db
      .selectFrom("companySettings")
      .select("accountingCutoverDate")
      .where("id", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).accountingCutoverDate;
}

test("M1: activation refuses equal missing inventory and GR/IR balances with account-specific details", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const saved = await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 100, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 100 }
    ]
  });

  const preview = await getMigrationClearing(db, args);
  expect(preview.total).toBe(0);
  expect(preview.reconciliationBlockers).toEqual(
    expect.arrayContaining([
      {
        accountId: f.account("inventory"),
        trialBalance: 100,
        carbon: 0,
        difference: 100
      },
      {
        accountId: f.account("grni"),
        trialBalance: -100,
        carbon: 0,
        difference: -100
      }
    ])
  );
  expect(preview.reconciliationBlockers).toHaveLength(2);

  const validation = await getActivationOpeningValidation(db, args);
  expect(validation.passed).toBe(false);

  const result = await attemptActivate(f);
  expect(result.error?.message).toContain(
    "Reconcile control accounts on the trial balance before setting up accounting:"
  );
  expect(result.error?.message).toContain(
    "asserted 100, Carbon 0, difference 100"
  );
  expect(result.error?.message).toContain(
    "asserted -100, Carbon 0, difference -100"
  );
  expect(await cutoverStamp(f)).toBeNull();
  expect(
    await db
      .selectFrom("journal")
      .select("status")
      .where("companyId", "=", f.companyId)
      .where("id", "=", saved.journalId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft" });
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("status", "=", "Posted")
      .execute()
  ).toEqual([]);
});

test("M1: partially supported control pair (100/100 with 50 supported) fails while exact match (50/50) passes", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  await receiveFiveParts(f, { id: "first", unitPrice: 10 });
  await moveBeforeCutover(f);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 100, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 100 }
    ]
  });
  const partialPreview = await getMigrationClearing(db, args);
  expect(partialPreview.total).toBe(0);
  expect(partialPreview.reconciliationBlockers).toEqual(
    expect.arrayContaining([
      {
        accountId: f.account("inventory"),
        trialBalance: 100,
        carbon: 50,
        difference: 50
      },
      {
        accountId: f.account("grni"),
        trialBalance: -100,
        carbon: -50,
        difference: -50
      }
    ])
  );
  const partialResult = await attemptActivate(f);
  expect(partialResult.error?.message).toContain(
    "asserted 100, Carbon 50, difference 50"
  );
  expect(partialResult.error?.message).toContain(
    "asserted -100, Carbon -50, difference -50"
  );
  expect(await cutoverStamp(f)).toBeNull();

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 50, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 50 }
    ]
  });
  const matchedPreview = await getMigrationClearing(db, args);
  expect(matchedPreview.reconciliationBlockers).toEqual([]);
  expect(matchedPreview.total).toBe(0);

  unwrap(await attemptActivate(f));
  expect(await cutoverStamp(f)).toBe(f.cutoverDate);
  expect(await glBalance(f, "inventory")).toBe(50);
  expect(await glBalance(f, "grni")).toBe(50);
});

test("M1: one-cent ($0.01) miss blocks independently of net clearing tolerance", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  await postServiceInvoice(f);
  await moveBeforeCutover(f);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };

  // Carbon supports $100.00 AR; trial balance asserts $100.01 AR.
  // Net clearing is $0.01 (right on MIGRATION_CLEARING_TOLERANCE), yet the
  // control assertion must still fail at settlement precision.
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("receivables"), debit: 100.01, credit: 0 },
      {
        accountId: f.account("retained-earnings"),
        debit: 0,
        credit: 100.01
      }
    ]
  });
  const preview = await getMigrationClearing(db, args);
  expect(preview.total).toBe(0.01);
  expect(preview.reconciliationBlockers).toEqual([
    {
      accountId: f.account("receivables"),
      trialBalance: 100.01,
      carbon: 100,
      difference: 0.01
    }
  ]);
  const refused = await attemptActivate(f);
  expect(refused.error?.message).toContain(
    "asserted 100.01, Carbon 100, difference 0.01"
  );
  expect(await cutoverStamp(f)).toBeNull();
});

test("M1: missing assertions, explicit zero assertions, negative control balances, and imported control mappings are enforced", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  await receiveFiveParts(f, { id: "first", unitPrice: 10 });
  await moveBeforeCutover(f);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };

  // No trial balance saved while Carbon has +50 Inventory / -50 GR/IR:
  // net clearing is 0, but both accounts have missing assertions.
  const missingPreview = await getMigrationClearing(db, args);
  expect(missingPreview.total).toBe(0);
  expect(missingPreview.controlBlockers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: f.account("inventory"),
        hasSourceAssertion: false,
        assertedSourceBalance: null,
        carbon: 50,
        status: "missing-assertion"
      }),
      expect.objectContaining({
        accountId: f.account("grni"),
        hasSourceAssertion: false,
        assertedSourceBalance: null,
        carbon: -50,
        status: "missing-assertion"
      })
    ])
  );
  expect((await attemptActivate(f)).error?.message).toContain(
    "missing assertion"
  );

  // Explicit zero on Inventory vs missing on GR/IR.
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [{ accountId: f.account("inventory"), debit: 0, credit: 0 }]
  });
  const explicitZeroPreview = await getMigrationClearing(db, args);
  expect(
    explicitZeroPreview.controlBlockers.find(
      (b) => b.accountId === f.account("inventory")
    )
  ).toMatchObject({
    hasSourceAssertion: true,
    assertedSourceBalance: 0,
    carbon: 50,
    status: "explicit-zero-mismatch"
  });
  expect(
    explicitZeroPreview.controlBlockers.find(
      (b) => b.accountId === f.account("grni")
    )
  ).toMatchObject({
    hasSourceAssertion: false,
    assertedSourceBalance: null,
    carbon: -50,
    status: "missing-assertion"
  });

  // Imported control mapping on a custom account must reconcile independently.
  const customControlId = `${f.prefix}-imported-control`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id: customControlId,
        name: "Imported Subledger Control",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: f.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        companyId: f.companyId,
        integration: "historical-migration",
        entityType: "controlAccount",
        entityId: customControlId,
        externalId: "EXT-CTRL-1",
        metadata: { isControlAccount: true },
        createdBy: USER
      })
      .execute();
  });
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 50, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 50 },
      { accountId: customControlId, debit: 250, credit: 0 },
      { accountId: f.account("payables"), debit: 0, credit: 250 }
    ]
  });
  const importedPreview = await getMigrationClearing(db, args);
  expect(importedPreview.controlAccountIds.has(customControlId)).toBe(true);
  expect(importedPreview.reconciliationBlockers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ accountId: customControlId, difference: 250 }),
      expect.objectContaining({
        accountId: f.account("payables"),
        difference: -250
      })
    ])
  );
  expect((await attemptActivate(f)).error?.message).toContain(
    "Imported Subledger Control"
  );

  // Negative debit-signed control balance: customer overpayment creates -$40 AR.
  const g = await createUnbookedCompany(db);
  await setRequiredScrapDefault(g);
  const invoiceId = await postServiceInvoice(g);
  unwrap(
    await invokePosting(
      handlesOf(g.ctx),
      "post-payment",
      {
        type: "post",
        paymentId: await pay(g, {
          id: "pay-over",
          invoiceId,
          amount: 140,
          applied: 100
        })
      },
      postPayment
    )
  );
  await moveBeforeCutover(g);
  const gArgs = { companyId: g.companyId, cutoverDate: g.cutoverDate };
  // Wrong sign (+40 debit on AR instead of -40 credit).
  await saveOpeningTrialBalance(db, {
    ...gArgs,
    userId: USER,
    lines: [
      { accountId: g.account("receivables"), debit: 40, credit: 0 },
      { accountId: g.account("retained-earnings"), debit: 0, credit: 40 }
    ]
  });
  expect((await attemptActivate(g)).error?.message).toContain(
    "asserted 40, Carbon -40, difference 80"
  );
  // Matching negative (credit) balance on AR passes.
  await saveOpeningTrialBalance(db, {
    ...gArgs,
    userId: USER,
    lines: [
      { accountId: g.account("receivables"), debit: 0, credit: 40 },
      { accountId: g.account("retained-earnings"), debit: 40, credit: 0 }
    ]
  });
  unwrap(await attemptActivate(g));
  expect(await glBalance(g, "receivables")).toBe(-40);
});

test("M1: applyCarbonToOpeningTrialBalance preserves frozen source assertions, requires a reviewed bridge, and rejects stale approvals", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  await receiveFiveParts(f, { id: "first", unitPrice: 10 });
  await moveBeforeCutover(f);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 100, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 100 }
    ]
  });

  // Unreviewed adoption must NOT silently overwrite the frozen source or unblock activation.
  await applyCarbonToOpeningTrialBalance(db, { ...args, userId: USER });
  const unreviewed = await getMigrationClearing(db, args);
  expect(unreviewed.unreviewedCarbonBridge).toBe(true);
  expect(unreviewed.frozenSourceTrialBalance).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: f.account("inventory"),
        debit: 100
      }),
      expect.objectContaining({ accountId: f.account("grni"), credit: 100 })
    ])
  );
  expect(unreviewed.reconciliationBlockers).toHaveLength(2);
  const blocked = await attemptActivate(f);
  expect(blocked.error?.message).toContain("reviewed bridge");
  expect(await cutoverStamp(f)).toBeNull();

  // Reviewed bridge requires an explanation note.
  await expect(
    applyCarbonToOpeningTrialBalance(db, {
      ...args,
      userId: USER,
      reviewedBridge: true,
      bridgeNote: "   "
    })
  ).rejects.toThrow(/explanation note/);

  // Approve an explicit reviewed bridge.
  await applyCarbonToOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    reviewedBridge: true,
    bridgeNote: "Controller approved $50 legacy stock/GRNI bridge"
  });
  const approved = await getMigrationClearing(db, args);
  expect(approved.reconciliationBlockers).toEqual([]);
  expect(approved.unreviewedCarbonBridge).toBe(false);
  expect(approved.staleCarbonBridge).toBe(false);
  // Original frozen source stays intact!
  expect(approved.frozenSourceTrialBalance).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: f.account("inventory"),
        debit: 100
      }),
      expect.objectContaining({ accountId: f.account("grni"), credit: 100 })
    ])
  );

  // Changing Carbon's supporting inventory cost makes the prior bridge approval stale!
  expect(
    await setCutoverItemCost(db, {
      companyId: f.companyId,
      userId: USER,
      itemId: f.partId,
      unitCost: 12
    })
  ).toBeNull();
  const stale = await getMigrationClearing(db, args);
  expect(stale.staleCarbonBridge).toBe(true);
  expect(stale.reconciliationBlockers).toHaveLength(1);
  expect((await attemptActivate(f)).error?.message).toContain("stale");
  expect(await cutoverStamp(f)).toBeNull();

  // Re-approving the bridge for the updated Carbon inventory ($60) allows activation
  // and preserves both frozen source and bridge metadata on the Posted opening journal.
  await applyCarbonToOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    reviewedBridge: true,
    bridgeNote: "Controller re-approved bridge after updated $12 cost review"
  });
  const { openingJournalId } = unwrap(await attemptActivate(f));
  expect(openingJournalId).toEqual(expect.any(String));
  const posted = await db
    .selectFrom("journal")
    .select("customFields")
    .where("companyId", "=", f.companyId)
    .where("id", "=", openingJournalId!)
    .executeTakeFirstOrThrow();
  expect(posted.customFields).toMatchObject({
    openingTrialBalanceAssertion: {
      lines: expect.arrayContaining([
        { accountId: f.account("inventory"), debit: 100, credit: 0 },
        { accountId: f.account("grni"), debit: 0, credit: 100 }
      ]),
      adoptedCarbonBridge: {
        reviewedBridge: true,
        bridgeNote:
          "Controller re-approved bridge after updated $12 cost review"
      }
    }
  });
});

test("M6: bank with zero outstanding items passes at 140/140 and fails at 200/140", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      name: "Operating",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 200,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("bank"), debit: 140, credit: 0 },
      { accountId: f.account("retained-earnings"), debit: 0, credit: 140 }
    ]
  });

  // Shared preview matches activation refusal.
  const preview = await getActivationOpeningValidation(db, args);
  expect(preview.passed).toBe(false);
  expect(preview.bankOpening.blockers).toEqual([
    expect.objectContaining({
      bankAccountId,
      openingStatementBalance: 200,
      unclearedTotal: 0,
      impliedBookBalance: 200,
      glBookBalance: 140,
      variance: 60
    })
  ]);
  const refused = await attemptActivate(f);
  expect(refused.error?.message).toContain("differs from the ledger by 60");
  expect(await cutoverStamp(f)).toBeNull();

  // Updating the opening statement to 140 ties out cleanly with 0 outstanding items.
  (
    await upsertBankAccount(ctx, {
      id: bankAccountId,
      name: "Operating",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 140,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  const ready = await getActivationOpeningValidation(db, args);
  expect(ready.passed).toBe(true);
  expect(ready.bankOpening.stagedItemCount).toBe(0);

  const { openingJournalId } = unwrap(await attemptActivate(f));
  expect(openingJournalId).toEqual(expect.any(String));
  expect(await glBalance(f, "bank")).toBe(140);
  expect(await glBalance(f, "migration-clearing")).toBe(0);
});

test("M6: $100,000 statement less $5,000 checks plus $2,000 deposit opens $97,000 once and links only staged items", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      name: "Main Checking",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 100000,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  (
    await importOpeningUnclearedBankItems(ctx, {
      bankAccountId,
      dryRun: false,
      items: [
        {
          externalId: "chk-4001",
          transactionDate: f.beforeCutover,
          description: "Steel Vendor",
          checkNumber: "4001",
          amount: -4000
        },
        {
          externalId: "chk-4002",
          transactionDate: f.beforeCutover,
          description: "Tooling Co",
          checkNumber: "4002",
          amount: -1000
        },
        {
          externalId: "dep-99",
          transactionDate: f.beforeCutover,
          description: "Customer Deposit",
          reference: "DEP-99",
          amount: 2000
        }
      ]
    })
  ).unwrap();
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("bank"), debit: 97000, credit: 0 },
      { accountId: f.account("retained-earnings"), debit: 0, credit: 97000 }
    ]
  });

  const { openingJournalId } = unwrap(await attemptActivate(f));
  expect(await glBalance(f, "bank")).toBe(97000);
  expect(await glBalance(f, "migration-clearing")).toBe(0);

  const bankLines = await db
    .selectFrom("journalLine")
    .select(["id", "amount", "documentLineReference"])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", openingJournalId!)
    .where("accountId", "=", f.account("bank"))
    .orderBy("amount")
    .execute();
  expect(bankLines.map((l) => Number(l.amount))).toEqual([
    -4000, -1000, 2000, 100000
  ]);
  const statementLine = bankLines.find(
    (l) => l.documentLineReference === `bank-opening-statement:${bankAccountId}`
  );
  expect(statementLine).toBeDefined();

  const linkedRows = await db
    .selectFrom("accountingCutoverBankItem")
    .select(["externalId", "journalLineId"])
    .where("companyId", "=", f.companyId)
    .orderBy("amount")
    .execute();
  expect(linkedRows).toHaveLength(3);
  expect(linkedRows.every((r) => r.journalLineId !== null)).toBe(true);
  expect(linkedRows.some((r) => r.journalLineId === statementLine!.id)).toBe(
    false
  );

  // Second activation is refused — opening never duplicates.
  expect((await attemptActivate(f)).error?.message).toBe(
    "Accounting is already set up."
  );
  expect(await glBalance(f, "bank")).toBe(97000);
});

test("M6: validates multiple registers together, credit card liability signs, missing evidence, and inactive registers", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const savingsAccountId = `${f.prefix}-savings`;
  const inactiveBankAccountId = `${f.prefix}-inactive-bank`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values([
        {
          id: savingsAccountId,
          name: "Savings",
          class: "Asset",
          accountType: "Bank",
          incomeBalance: "Balance Sheet",
          companyGroupId: f.groupId,
          createdBy: USER
        },
        {
          id: inactiveBankAccountId,
          name: "Old Bank",
          class: "Asset",
          accountType: "Bank",
          incomeBalance: "Balance Sheet",
          companyGroupId: f.groupId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("account")
      .set({ accountType: "Credit Card" })
      .where("companyGroupId", "=", f.groupId)
      .where("id", "=", f.account("card"))
      .execute();
  });

  // Register 1 (Operating): ties 100 === 100.
  (
    await upsertBankAccount(ctx, {
      name: "Operating",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 100,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  // Register 2 (Savings): mismatches 300 vs 250 GL (0 outstanding items).
  const { id: savingsId } = (
    await upsertBankAccount(ctx, {
      name: "Savings",
      currencyCode: "USD",
      glAccountId: savingsAccountId,
      openingStatementBalance: 300,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  // Register 3 (Corporate Card, Liability): wrong positive sign (+500 instead of -500).
  const { id: cardId } = (
    await upsertBankAccount(ctx, {
      name: "Corporate Card",
      currencyCode: "USD",
      glAccountId: f.account("card"),
      openingStatementBalance: 500,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  // Register 4 (Old Bank): inactive with GL exposure ($25) — must block!
  await db
    .insertInto("bankAccount")
    .values({
      companyId: f.companyId,
      name: "Closed Bank",
      currencyCode: "USD",
      glAccountId: inactiveBankAccountId,
      openingStatementBalance: 0,
      openingStatementDate: null,
      active: false,
      createdBy: USER
    })
    .execute();

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("bank"), debit: 100, credit: 0 },
      { accountId: savingsAccountId, debit: 250, credit: 0 },
      { accountId: inactiveBankAccountId, debit: 25, credit: 0 },
      { accountId: f.account("card"), debit: 0, credit: 500 },
      { accountId: f.account("retained-earnings"), debit: 125, credit: 0 }
    ]
  });

  const validation = await getActivationOpeningValidation(db, args);
  expect(validation.passed).toBe(false);
  expect(validation.bankOpening.blockers).toHaveLength(3);
  expect(validation.bankOpening.errorMessage).toContain("Savings");
  expect(validation.bankOpening.errorMessage).toContain("Corporate Card");
  expect(validation.bankOpening.errorMessage).toContain("Closed Bank");
  expect((await attemptActivate(f)).error?.message).toContain("Savings");

  // Wrong opening statement date (not D - 1) on an active register is refused.
  const wrongDate = `${f.beforeCutover.slice(0, 8)}01`;
  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: wrongDate })
    .where("companyId", "=", f.companyId)
    .where("id", "=", savingsId)
    .execute();
  const wrongDateValidation = await getActivationOpeningValidation(db, args);
  expect(wrongDateValidation.bankOpening.errorMessage).toContain(
    "The opening statement must end the day before cutover"
  );

  // Also test missing opening statement date on an active register with GL exposure.
  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: null })
    .where("companyId", "=", f.companyId)
    .where("id", "=", savingsId)
    .execute();
  const missingDate = await getActivationOpeningValidation(db, args);
  expect(missingDate.bankOpening.errorMessage).toContain(
    "missing an opening statement date"
  );

  // Fix Savings (250), Corporate Card (-400 statement + -100 uncleared charge = -500 GL),
  // and clear GL exposure on the inactive bank.
  (
    await upsertBankAccount(ctx, {
      id: savingsId,
      name: "Savings",
      currencyCode: "USD",
      glAccountId: savingsAccountId,
      openingStatementBalance: 250,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  (
    await upsertBankAccount(ctx, {
      id: cardId,
      name: "Corporate Card",
      currencyCode: "USD",
      glAccountId: f.account("card"),
      openingStatementBalance: -400,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  (
    await importOpeningUnclearedBankItems(ctx, {
      bankAccountId: cardId,
      dryRun: false,
      items: [
        {
          externalId: "cc-charge-1",
          transactionDate: f.beforeCutover,
          description: "Pending travel charge",
          amount: -100
        }
      ]
    })
  ).unwrap();
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("bank"), debit: 100, credit: 0 },
      { accountId: savingsAccountId, debit: 250, credit: 0 },
      { accountId: f.account("card"), debit: 0, credit: 500 },
      { accountId: f.account("retained-earnings"), debit: 150, credit: 0 }
    ]
  });

  unwrap(await attemptActivate(f));
  expect(await glBalance(f, "bank")).toBe(100);
  expect(await glBalance(f, "card")).toBe(500);
  expect(await glBalance(f, "migration-clearing")).toBe(0);
});

test.for([
  {
    code: "JPY",
    decimals: 0,
    statement: 10000,
    check: -1500,
    matchedBook: 8500,
    mismatchedBook: 8501,
    expectedVariance: "-1"
  },
  {
    code: "KWD",
    decimals: 3,
    statement: 100.125,
    check: -0.005,
    matchedBook: 100.12,
    mismatchedBook: 100.121,
    expectedVariance: "-0.001"
  }
] as const)(
  "M6: respects $code ($decimals decimal places) precision across validation and opening journal",
  async (
    {
      code,
      decimals,
      statement,
      check,
      matchedBook,
      mismatchedBook,
      expectedVariance
    },
    { db }
  ) => {
    const f = await createUnbookedCompany(db);
    await setRequiredScrapDefault(f);
    await updateCompanyWithBaseCurrencyChange(db, f.companyId, {
      baseCurrencyCode: code,
      keepRecordCurrencies: false,
      updatedBy: USER
    });
    await db
      .updateTable("currency")
      .set({ decimalPlaces: decimals, active: true })
      .where("companyGroupId", "=", f.groupId)
      .where("code", "=", code)
      .execute();

    const ctx = systemServiceOf(f.ctx, f.groupId);
    const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
    const { id: bankAccountId } = (
      await upsertBankAccount(ctx, {
        name: `${code} Operating`,
        currencyCode: code,
        glAccountId: f.account("bank"),
        openingStatementBalance: statement,
        openingStatementDate: f.beforeCutover
      })
    ).unwrap();
    (
      await importOpeningUnclearedBankItems(ctx, {
        bankAccountId,
        dryRun: false,
        items: [
          {
            externalId: `${code}-chk-1`,
            transactionDate: f.beforeCutover,
            description: "Outstanding check",
            amount: check
          }
        ]
      })
    ).unwrap();

    // Off by 1 minor unit in the target currency -> refused!
    await saveOpeningTrialBalance(db, {
      ...args,
      userId: USER,
      lines: [
        { accountId: f.account("bank"), debit: mismatchedBook, credit: 0 },
        {
          accountId: f.account("retained-earnings"),
          debit: 0,
          credit: mismatchedBook
        }
      ]
    });
    const refused = await attemptActivate(f);
    expect(refused.error?.message).toContain(
      `differs from the ledger by ${expectedVariance}`
    );
    expect(await cutoverStamp(f)).toBeNull();

    // Exact minor-unit match -> succeeds!
    await saveOpeningTrialBalance(db, {
      ...args,
      userId: USER,
      lines: [
        { accountId: f.account("bank"), debit: matchedBook, credit: 0 },
        {
          accountId: f.account("retained-earnings"),
          debit: 0,
          credit: matchedBook
        }
      ]
    });
    unwrap(await attemptActivate(f));
    expect(await glBalance(f, "bank")).toBeCloseTo(matchedBook, decimals);
  }
);

test("M1 & M6: empty greenfield company with no trial balance or open exposure activates cleanly", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  // Active zero-balance bank register with valid opening statement date on D - 1.
  (
    await upsertBankAccount(ctx, {
      name: "New Operating Account",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 0,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();

  const result = unwrap(await attemptActivate(f));
  expect(result.openingJournalId).toBeNull();
  expect(await cutoverStamp(f)).toBe(f.cutoverDate);
});

test("M6: concurrent bank register edits serialize with activation under the lock", async ({
  db,
  connect
}) => {
  const f = await createUnbookedCompany(db);
  await setRequiredScrapDefault(f);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const args = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const { id: bankAccountId } = (
    await upsertBankAccount(ctx, {
      name: "Operating",
      currencyCode: "USD",
      glAccountId: f.account("bank"),
      openingStatementBalance: 140,
      openingStatementDate: f.beforeCutover
    })
  ).unwrap();
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: f.account("bank"), debit: 140, credit: 0 },
      { accountId: f.account("retained-earnings"), debit: 0, credit: 140 }
    ]
  });

  // Race activation against staging an unexplained check on a second DB connection.
  const secondDb = await connect();
  const secondCtx = systemServiceOf({ ...f.ctx, db: secondDb }, f.groupId);
  const [activationResult, stageResult] = await Promise.all([
    attemptActivate(f),
    importOpeningUnclearedBankItems(secondCtx, {
      bankAccountId,
      dryRun: false,
      items: [
        {
          externalId: "race-chk-1",
          transactionDate: f.beforeCutover,
          description: "Concurrent check",
          amount: -20
        }
      ]
    })
  ]);

  // Either activation ran first (staging is refused because accounting is now
  // enabled and GL opened at 140), or staging committed first (activation is
  // refused because implied book 120 != ledger 140). Both can never succeed.
  const activated = activationResult.error === null;
  const staged = stageResult.isOk();
  expect(activated && staged).toBe(false);
  expect(activated || staged).toBe(true);
  if (activated) {
    expect(await cutoverStamp(f)).toBe(f.cutoverDate);
    expect(await glBalance(f, "bank")).toBe(140);
  } else {
    expect(await cutoverStamp(f)).toBeNull();
    expect(activationResult.error?.message).toContain(
      "differs from the ledger by -20"
    );
  }
});
