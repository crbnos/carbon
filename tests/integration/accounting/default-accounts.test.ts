// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createInvoicedCompany } from "@tests/helpers/payment";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import {
  defaultAccountValidator,
  defaultIncomeAcountValidator
} from "~/modules/accounting/accounting.models";
import {
  getDefaultAccounts,
  updateDefaultAccounts
} from "~/modules/accounting/accounting.service";

test("Sales and Shipping Revenue require distinct active Revenue leaves in the company's group", async ({
  client,
  connect,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const revenue = {
    class: "Revenue" as const,
    incomeBalance: "Income Statement" as const,
    companyGroupId: company.groupId,
    createdBy: "system"
  };
  const account = async (
    key: string,
    overrides: Record<string, unknown> = {}
  ) => {
    const id = `${company.companyId}-${key}`;
    await db
      .insertInto("account")
      .values({ ...revenue, id, name: key, ...overrides } as never)
      .execute();
    return id;
  };
  const shipping = await account("shipping");
  await db
    .updateTable("accountDefault")
    .set({ salesShippingRevenueAccount: shipping })
    .where("companyId", "=", company.companyId)
    .execute();
  const stored = async (companyId = company.companyId) =>
    (await getDefaultAccounts(client, companyId)).data;
  const before = await stored();
  const theirs = await stored(otherCompany.companyId);

  const {
    salesShippingRevenueAccount: _,
    migrationClearingAccount: _clearing,
    ...accounts
  } = Object.fromEntries(
    Object.keys(defaultAccountValidator.shape).map((key) => [
      key,
      (before as Record<string, string | null>)[key] ??
        company.account("control")
    ])
  );
  const save = (
    overrides: Record<string, string>,
    companyId = company.companyId
  ) =>
    updateDefaultAccounts(client, {
      ...defaultAccountValidator.parse({ ...accounts, ...overrides }),
      companyId,
      updatedBy: "system"
    });

  const notLeaf = {
    message:
      "Shipping revenue must be an active Revenue leaf account in this company group"
  };
  const sameAsSales = {
    message: "Select a shipping revenue account distinct from Sales"
  };
  for (const [id, refusal] of [
    ["missing", notLeaf],
    [
      await account("foreign", { companyGroupId: otherCompany.groupId }),
      notLeaf
    ],
    [await account("inactive", { active: false }), notLeaf],
    [await account("group", { isGroup: true }), notLeaf],
    [await account("expense", { class: "Expense" }), notLeaf],
    [await account("asset", { incomeBalance: "Balance Sheet" }), notLeaf],
    [accounts.salesAccount!, sameAsSales]
  ] as const) {
    const { error } = await save({ salesShippingRevenueAccount: id });
    expect(error).toMatchObject(refusal);
    expect(await stored()).toEqual(before);
  }
  expect(
    (await save({ salesAccount: company.account("loss") })).error
  ).toMatchObject({
    message:
      "Sales must be an active Revenue leaf account in this company group"
  });
  expect(await stored()).toEqual(before);
  // The account kept is checked too: Sales may not move onto it.
  expect((await save({ salesAccount: shipping })).error).toMatchObject(
    sameAsSales
  );
  // An unknown company has no defaults row to update.
  expect(
    (await save({ salesShippingRevenueAccount: shipping }, "unknown")).error
  ).toMatchObject({ code: "PGRST116" });
  // Another company's group does not have this account.
  expect(
    (
      await save(
        { salesShippingRevenueAccount: shipping },
        otherCompany.companyId
      )
    ).error
  ).toMatchObject(notLeaf);
  expect(await stored()).toEqual(before);
  expect(await stored(otherCompany.companyId)).toEqual(theirs);

  // An older client sends no shipping account.
  expect((await save({})).error).toBeNull();
  expect((await stored())?.salesShippingRevenueAccount).toBe(shipping);
  const custom = await account("custom");
  expect(
    (await save({ salesShippingRevenueAccount: custom })).error
  ).toBeNull();
  expect((await stored())?.salesShippingRevenueAccount).toBe(custom);
  expect((await save({ salesAccount: shipping })).error).toBeNull();
  expect(await stored()).toMatchObject({
    salesAccount: shipping,
    salesShippingRevenueAccount: custom
  });
  // An older client omits Shipping. A concurrent change must not make its new Sales account illegal.
  const next = await account("next");
  const holder = await connect();
  const { edit } = await holder.transaction().execute(async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ salesShippingRevenueAccount: next })
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    let settled = false;
    const edit = save({ salesAccount: next }).finally(() => {
      settled = true;
    });
    await waitUntilAnyBlockedBy(db, await backendPid(trx), () => settled);
    return { edit };
  });
  expect((await edit).error).toMatchObject({ code: "CARBON_NOT_APPLIED" });
  expect(await stored()).toMatchObject({
    salesAccount: shipping,
    salesShippingRevenueAccount: next
  });
  expect(await stored(otherCompany.companyId)).toEqual(theirs);
});

test("an empty shipping revenue account is refused, not read as left out", () => {
  const income = Object.fromEntries(
    Object.keys(defaultIncomeAcountValidator.shape).map((key) => [key, key])
  );
  const accepts = (salesShippingRevenueAccount?: string) =>
    defaultIncomeAcountValidator.safeParse({
      ...income,
      salesShippingRevenueAccount
    }).success;
  expect([accepts("account"), accepts(undefined), accepts("")]).toEqual([
    true,
    true,
    false
  ]);
});

test("editing other defaults preserves legacy mappings but bank and equity replacements must be eligible", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { companyId, account, groupId } = company;
  const shipping = account("shipping");
  const cash = account("cash");
  await db
    .insertInto("account")
    .values([
      {
        id: shipping,
        name: "Shipping",
        class: "Revenue",
        incomeBalance: "Income Statement",
        companyGroupId: groupId,
        createdBy: "system"
      },
      {
        id: cash,
        name: "Cash",
        class: "Asset",
        accountType: "Cash",
        incomeBalance: "Balance Sheet",
        companyGroupId: groupId,
        createdBy: "system"
      }
    ])
    .execute();
  const stored = async () =>
    (await getDefaultAccounts(client, companyId)).data!;
  const before = await stored();
  const save = (changes: Record<string, string>) =>
    updateDefaultAccounts(client, {
      ...defaultAccountValidator.parse({
        ...Object.fromEntries(
          Object.entries(before).map(([key, value]) => [
            key,
            value ?? account("control")
          ])
        ),
        migrationClearingAccount: "",
        salesShippingRevenueAccount: shipping,
        ...changes
      }),
      companyId,
      updatedBy: "system"
    });
  for (const [role, id] of [
    ["bankCashAccount", account("control")],
    ["retainedEarningsAccount", account("sales")],
    ["migrationClearingAccount", cash]
  ] as const) {
    expect((await save({ [role]: id })).error).toMatchObject({
      message: expect.any(String)
    });
    expect(await stored()).toEqual(before);
  }
  expect((await save({ bankCashAccount: cash })).error).toBeNull();
  expect(await stored()).toMatchObject({
    bankCashAccount: cash,
    bankLocalCurrencyAccount: before.bankLocalCurrencyAccount,
    retainedEarningsAccount: before.retainedEarningsAccount,
    salesShippingRevenueAccount: shipping
  });
});

test("an omitted warranty account stays set and blank optional accounts clear", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const shipping = `${company.companyId}-shipping`;
  await db
    .insertInto("account")
    .values({
      id: shipping,
      name: "shipping",
      class: "Revenue",
      incomeBalance: "Income Statement",
      companyGroupId: company.groupId,
      createdBy: "system"
    } as never)
    .execute();
  await db
    .updateTable("accountDefault")
    .set({
      salesShippingRevenueAccount: shipping,
      warrantyExpenseAccount: company.account("loss"),
      serviceRevenueAccount: company.account("control")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const before = (await getDefaultAccounts(client, company.companyId))
    .data as Record<string, string | null>;
  const { warrantyExpenseAccount: _, ...accounts } = Object.fromEntries(
    Object.keys(defaultAccountValidator.shape).map((key) => [
      key,
      before[key] ?? company.account("control")
    ])
  );

  const save = (changes: Record<string, string>) =>
    updateDefaultAccounts(client, {
      ...defaultAccountValidator.parse({
        ...accounts,
        migrationClearingAccount: "",
        ...changes
      }),
      companyId: company.companyId,
      updatedBy: "system"
    });
  expect((await save({})).error).toBeNull();
  expect(
    (await getDefaultAccounts(client, company.companyId)).data
      ?.warrantyExpenseAccount
  ).toBe(company.account("loss"));

  // The defaults form posts a cleared optional field as "", and each
  // column is a foreign key to an account.
  const cleared = await save({
    warrantyExpenseAccount: "",
    serviceRevenueAccount: "",
    costOfServiceAccount: ""
  });
  expect(cleared.error).toBeNull();
  const after = (await getDefaultAccounts(client, company.companyId)).data;
  expect(after).toMatchObject({
    warrantyExpenseAccount: null,
    serviceRevenueAccount: null,
    costOfServiceAccount: null
  });
});
