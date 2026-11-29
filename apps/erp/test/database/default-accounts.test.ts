// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  defaultAccountValidator,
  defaultIncomeAcountValidator
} from "~/modules/accounting/accounting.models";
import {
  getDefaultAccounts,
  updateDefaultAccounts
} from "~/modules/accounting/accounting.service";
import { postgrestTest } from "./fixtures/local-supabase";
import { paymentFixture } from "./fixtures/payment";

postgrestTest(
  "shipping revenue is kept, or set to an active Revenue account of the company's group apart from Sales",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const revenue = {
        class: "Revenue" as const,
        incomeBalance: "Income Statement" as const,
        companyGroupId: f.groupId,
        createdBy: "system"
      };
      const account = async (
        key: string,
        overrides: Record<string, unknown> = {}
      ) => {
        const id = `${f.companyId}-${key}`;
        await f.db
          .insertInto("account")
          .values({ ...revenue, id, name: key, ...overrides } as never)
          .execute();
        return id;
      };
      const shipping = await account("shipping");
      await f.db
        .updateTable("accountDefault")
        .set({ salesShippingRevenueAccount: shipping })
        .where("companyId", "=", f.companyId)
        .execute();
      const stored = async (companyId = f.companyId) =>
        (await getDefaultAccounts(client, companyId)).data;
      const before = await stored();
      const theirs = await stored(other.companyId);

      const { salesShippingRevenueAccount: _, ...accounts } =
        Object.fromEntries(
          Object.keys(defaultAccountValidator.shape).map((key) => [
            key,
            (before as Record<string, string | null>)[key] ??
              f.account("control")
          ])
        );
      const save = (
        overrides: Record<string, string>,
        companyId = f.companyId
      ) =>
        updateDefaultAccounts(client, {
          ...defaultAccountValidator.parse({ ...accounts, ...overrides }),
          companyId,
          updatedBy: "system"
        });

      for (const id of [
        "missing",
        await account("foreign", { companyGroupId: other.groupId }),
        await account("inactive", { active: false }),
        await account("group", { isGroup: true }),
        await account("expense", { class: "Expense" }),
        await account("asset", { incomeBalance: "Balance Sheet" }),
        accounts.salesAccount!
      ]) {
        const { error } = await save({ salesShippingRevenueAccount: id });
        expect(error).toBeTruthy();
        expect(await stored()).toEqual(before);
      }
      // The account kept is checked too: Sales may not move onto it.
      expect((await save({ salesAccount: shipping })).error).toBeTruthy();
      expect(
        (await save({ salesShippingRevenueAccount: shipping }, "unknown")).error
      ).toBeTruthy();
      // Another company's group does not have this account.
      expect(
        (await save({ salesShippingRevenueAccount: shipping }, other.companyId))
          .error
      ).toBeTruthy();
      expect(await stored()).toEqual(before);
      expect(await stored(other.companyId)).toEqual(theirs);

      // An older client sends no shipping account.
      expect((await save({})).error).toBeNull();
      expect((await stored())?.salesShippingRevenueAccount).toBe(shipping);
      const custom = await account("custom");
      expect(
        (await save({ salesShippingRevenueAccount: custom })).error
      ).toBeNull();
      expect((await stored())?.salesShippingRevenueAccount).toBe(custom);
      expect(await stored(other.companyId)).toEqual(theirs);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

it("an empty shipping revenue account is refused, not read as left out", () => {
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
