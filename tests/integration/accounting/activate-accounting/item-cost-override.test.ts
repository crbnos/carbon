// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The opening cost typed for a FIFO item on the enable wizard's Inventory
// step, against the live database. The page, Migration Clearing and the
// enable read it through one function, so the item opens at the typed cost.

import {
  ACCOUNTING_ALREADY_SET_UP,
  getCutoverInventory,
  getCutoverInventoryValuation,
  saveOpeningTrialBalance,
  setCutoverItemCost
} from "@carbon/database/accounting-cutover-reads";
import { expectOk, expectRefusal } from "@carbon/testing/result";
import {
  createUnbookedCompany,
  enableWithStockAtTen,
  moveBeforeCutover,
  openLayersValue,
  receiveFiveParts
} from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import { USER, unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { setCutoverItemCost as setCutoverItemCostAs } from "~/modules/accounting/accounting.server";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

test("a typed cost decides a FIFO item's opening value", async ({ db }) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const partCost = () =>
    db
      .selectFrom("itemCost")
      .select("unitCost")
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
  const partCostBefore = await partCost();

  const [layered] = await getCutoverInventory(db, args);
  expect(layered).toMatchObject({
    itemId: company.partId,
    quantity: 10,
    costingMethod: "FIFO",
    costOverridden: false
  });
  expect(layered!.layerUnitCost).toBe(layered!.unitCost);
  const layerUnitCost = layered!.layerUnitCost;

  const set = (unitCost: number | null) =>
    setCutoverItemCost(db, {
      companyId: company.companyId,
      userId: USER,
      itemId: company.partId,
      unitCost
    });

  expect(await set(2.5)).toBeNull();
  const typed = await getCutoverInventoryValuation(db, args);
  expect(typed.items[0]).toMatchObject({
    unitCost: 2.5,
    layerUnitCost,
    costOverridden: true,
    value: 25
  });
  expect(typed.total).toBe(25);

  // Clearing it opens the item at its layer cost again.
  expect(await set(null)).toBeNull();
  const [cleared] = await getCutoverInventory(db, args);
  expect(cleared).toMatchObject({
    unitCost: layerUnitCost,
    costOverridden: false
  });

  // Typed again, the enable opens the stock at it.
  expect(await set(2.5)).toBeNull();
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("inventory"), debit: 25, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 75, credit: 0 },
      { accountId: company.account("grni"), debit: 0, credit: 100 }
    ]
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );
  expect(await openLayersValue(company)).toBe(25);

  // The part's own unit cost is not the opening cost.
  expect(await partCost()).toEqual(partCostBefore);
});

test("the typed cost is refused for an Average item and after the cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 10 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 10 });
  await moveBeforeCutover(company);
  const set = () =>
    setCutoverItemCost(db, {
      companyId: company.companyId,
      userId: USER,
      itemId: company.partId,
      unitCost: 2.5
    });
  const setMethod = (costingMethod: "Average" | "FIFO") =>
    db
      .updateTable("itemCost")
      .set({ costingMethod })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();

  await setMethod("Average");
  expect(await set()).toEqual(expect.any(String));
  const saved = await db
    .selectFrom("accountingCutoverItemCost")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(saved).toEqual([]);
  await setMethod("FIFO");

  await enableWithStockAtTen(company);
  expect(await set()).toBe(ACCOUNTING_ALREADY_SET_UP);
});

test("an accounting setup editor sets the cost, a viewer of the setup cannot", async ({
  db,
  client
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 10 });
  await moveBeforeCutover(company);
  const as = callersOf(company, client);
  const set = (held: Parameters<typeof as.employee>[0]) =>
    setCutoverItemCostAs(as.employee(held), {
      itemId: company.partId,
      unitCost: 2.5
    });
  const typedCost = () =>
    db
      .selectFrom("accountingCutoverItemCost")
      .select("unitCost")
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.partId)
      .executeTakeFirst();

  // Opening the setup wizard needs View; saving a cost needs Edit.
  const viewer = await set({ "settings.accounting": ["view"] });
  expect(expectRefusal(viewer)).toMatchObject({ category: "forbidden" });
  expect(await typedCost()).toBeUndefined();

  // Either page of the setup gate admits an edit.
  const reporting = await set({ "accounting.reporting": "all" });
  expect(expectOk(reporting)).toEqual({ itemId: company.partId });
  const settings = await set({ "settings.accounting": "all" });
  expectOk(settings);
  expect(await typedCost()).toEqual({ unitCost: 2.5 });
});
