// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A refusal at the edge of the cutover: the trial balance save takes only
// active posting accounts.

import {
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { USER } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

test("the trial balance save refuses a group account and an inactive account", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .insertInto("account")
    .values([
      {
        id: `${company.prefix}-group-account`,
        name: "Group account",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        isGroup: true,
        companyGroupId: company.groupId,
        createdBy: USER
      },
      {
        id: `${company.prefix}-inactive-account`,
        name: "Inactive account",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        active: false,
        companyGroupId: company.groupId,
        createdBy: USER
      }
    ])
    .execute();
  const save = (accountId: string) =>
    saveOpeningTrialBalance(db, {
      companyId: company.companyId,
      cutoverDate: company.cutoverDate,
      userId: USER,
      lines: [
        { accountId, debit: 10, credit: 0 },
        {
          accountId: company.account("retained-earnings"),
          debit: 0,
          credit: 10
        }
      ]
    });

  await expect(save(`${company.prefix}-group-account`)).rejects.toThrow(
    "Account Group account must be an active posting account"
  );
  await expect(save(`${company.prefix}-inactive-account`)).rejects.toThrow(
    "Account Inactive account must be an active posting account"
  );
  // A posting account still saves.
  await expect(save(company.account("bank"))).resolves.toMatchObject({
    journalId: expect.any(String)
  });
});

test("offsetting control differences cannot hide an unrecorded supplier advance during activation", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({
      supplierPrepaymentAccount: company.account("fixed-assets"),
      scrapAccount: company.account("scrap")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const saved = await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("fixed-assets"), debit: 100, credit: 0 },
      { accountId: company.account("payables"), debit: 0, credit: 100 }
    ]
  });
  const clearing = await getMigrationClearing(db, args);
  expect(clearing.total).toBe(0);
  expect(clearing.reconciliationBlockers).toEqual(
    expect.arrayContaining([
      {
        accountId: company.account("fixed-assets"),
        trialBalance: 100,
        carbon: 0,
        difference: 100
      },
      {
        accountId: company.account("payables"),
        trialBalance: -100,
        carbon: 0,
        difference: -100
      }
    ])
  );
  expect(clearing.reconciliationBlockers).toHaveLength(2);
  const refused = await invokePosting(
    handlesOf(company.ctx),
    "activate-accounting",
    { ...args, confirmation: company.companyName },
    activateAccounting
  );
  expect(refused.error?.message).toContain(
    "Reconcile control accounts on the trial balance before setting up accounting:"
  );
  expect(refused.error?.message).toContain(
    "asserted 100, Carbon 0, difference 100"
  );
  expect(refused.error?.message).toContain(
    "asserted -100, Carbon 0, difference -100"
  );
  expect(
    await db
      .selectFrom("companySettings")
      .select("accountingCutoverDate")
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ accountingCutoverDate: null });
  expect(
    await db
      .selectFrom("journal")
      .select("status")
      .where("id", "=", saved.journalId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft" });
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("status", "=", "Posted")
      .execute()
  ).toEqual([]);
  await saveOpeningTrialBalance(db, { ...args, userId: USER, lines: [] });
  const enabled = await invokePosting(
    handlesOf(company.ctx),
    "activate-accounting",
    { ...args, confirmation: company.companyName },
    activateAccounting
  );
  expect(enabled.error).toBeNull();
  expect(
    await db
      .selectFrom("companySettings")
      .select("accountingCutoverDate")
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ accountingCutoverDate: company.cutoverDate });
});
