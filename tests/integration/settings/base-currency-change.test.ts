// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A base currency change relabels: every amount keeps its number, and the rows
// written in the old base follow it to the new one in the same transaction.

import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { testId, type Db } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import {
  getBaseCurrencyChangePreview,
  updateCompanyWithBaseCurrencyChange
} from "~/modules/settings/settings.service";

const USER = "system";

/** A company with no transactions in USD, with one of each row a change moves. */
async function createTrialCompany(db: Db) {
  const prefix = testId();
  const group = await db
    .insertInto("companyGroup")
    .values({ id: `${prefix}-group`, name: prefix, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  const company = await db
    .insertInto("company")
    .values({
      id: `${prefix}-company`,
      name: prefix,
      baseCurrencyCode: "USD",
      companyGroupId: group.id
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const companyId = company.id;
  const elimination = await db
    .insertInto("company")
    .values({
      id: `${prefix}-elimination`,
      name: `${prefix} eliminations`,
      baseCurrencyCode: "USD",
      companyGroupId: group.id,
      parentCompanyId: companyId,
      isEliminationEntity: true
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const customer = await db
    .insertInto("customer")
    .values({
      name: "Customer",
      companyId,
      currencyCode: "USD",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const supplier = await db
    .insertInto("supplier")
    .values({
      name: "Supplier",
      companyId,
      currencyCode: "USD",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const item = await db
    .insertInto("item")
    .values({
      readableId: `BC-${prefix}`,
      name: "Part",
      type: "Part",
      itemTrackingType: "Inventory",
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("supplierPart")
    .values({
      itemId: item.id,
      supplierId: supplier.id,
      companyId,
      currencyCode: "USD",
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("supplierBankAccount")
    .values({
      supplierId: supplier.id,
      companyId,
      name: "Operating",
      currencyCode: "USD",
      createdBy: USER
    })
    .execute();
  // The item's insert writes its sale price row in the base.
  await db
    .updateTable("itemUnitSalePrice")
    .set({ unitSalePrice: 12 })
    .where("itemId", "=", item.id)
    .where("companyId", "=", companyId)
    .execute();
  await db
    .insertInto("itemRentalRate")
    .values({
      itemId: item.id,
      companyId,
      currencyCode: "USD",
      dayRate: 40,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("customerItemRentalRate")
    .values({
      itemId: item.id,
      customerId: customer.id,
      companyId,
      currencyCode: "USD",
      dayRate: 35,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("exchangeRateOverride")
    .values({ companyId, currencyCode: "EUR", rate: 0.9, createdBy: USER })
    .execute();
  await db
    .insertInto("currency")
    .values({
      code: "EUR",
      decimalPlaces: 2,
      active: false,
      historicalExchangeRate: 1.1,
      companyGroupId: group.id,
      createdBy: USER
    })
    .execute();

  const read = async () => {
    const codeOf = (
      table: "customer" | "supplier" | "supplierPart" | "supplierBankAccount"
    ) =>
      db
        .selectFrom(table)
        .select("currencyCode")
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow()
        .then((row) => row.currencyCode);
    return {
      company: await db
        .selectFrom("company")
        .select("baseCurrencyCode")
        .where("id", "=", companyId)
        .executeTakeFirstOrThrow()
        .then((row) => row.baseCurrencyCode),
      eliminationEntity: await db
        .selectFrom("company")
        .select("baseCurrencyCode")
        .where("id", "=", elimination.id)
        .executeTakeFirstOrThrow()
        .then((row) => row.baseCurrencyCode),
      customer: await codeOf("customer"),
      supplier: await codeOf("supplier"),
      supplierPart: await codeOf("supplierPart"),
      bankAccount: await codeOf("supplierBankAccount"),
      salePrices: await db
        .selectFrom("itemUnitSalePrice")
        .select(["currencyCode", "unitSalePrice"])
        .where("companyId", "=", companyId)
        .execute(),
      rentalRates: await db
        .selectFrom("itemRentalRate")
        .select(["currencyCode", "dayRate"])
        .where("companyId", "=", companyId)
        .orderBy("currencyCode")
        .execute(),
      customerRentalRates: await db
        .selectFrom("customerItemRentalRate")
        .select(["currencyCode", "dayRate"])
        .where("companyId", "=", companyId)
        .orderBy("currencyCode")
        .execute(),
      overrides: await db
        .selectFrom("exchangeRateOverride")
        .select("currencyCode")
        .where("companyId", "=", companyId)
        .execute(),
      activeCurrencies: await db
        .selectFrom("currency")
        .select("code")
        .where("companyGroupId", "=", group.id)
        .where("active", "=", true)
        .execute()
        .then((rows) => rows.map((row) => row.code)),
      historicalRates: await db
        .selectFrom("currency")
        .select(["code", "historicalExchangeRate"])
        .where("companyGroupId", "=", group.id)
        .where("historicalExchangeRate", "is not", null)
        .execute()
    };
  };

  return {
    companyId,
    eliminationId: elimination.id,
    itemId: item.id,
    customerId: customer.id,
    read
  };
}

const change = (
  db: Db,
  companyId: string,
  baseCurrencyCode: string,
  keepRecordCurrencies = false
) =>
  updateCompanyWithBaseCurrencyChange(db, companyId, {
    baseCurrencyCode,
    keepRecordCurrencies,
    updatedBy: USER
  });

test("a change moves the old base's records, prices, rental rates and elimination entity, clears the group's historical rates, and keeps every amount", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await change(db, f.companyId, "CAD");
  expect(await f.read()).toEqual({
    company: "CAD",
    eliminationEntity: "CAD",
    customer: "CAD",
    supplier: "CAD",
    supplierPart: "CAD",
    bankAccount: "CAD",
    salePrices: [{ currencyCode: "CAD", unitSalePrice: 12 }],
    rentalRates: [{ currencyCode: "CAD", dayRate: 40 }],
    customerRentalRates: [{ currencyCode: "CAD", dayRate: 35 }],
    overrides: [],
    activeCurrencies: ["CAD"],
    historicalRates: []
  });
});

test("keepRecordCurrencies leaves customers, suppliers, supplier parts and bank accounts in the old base", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await change(db, f.companyId, "CAD", true);
  const after = await f.read();
  expect({
    customer: after.customer,
    supplier: after.supplier,
    supplierPart: after.supplierPart,
    bankAccount: after.bankAccount,
    salePrices: after.salePrices
  }).toEqual({
    customer: "USD",
    supplier: "USD",
    supplierPart: "USD",
    bankAccount: "USD",
    salePrices: [{ currencyCode: "CAD", unitSalePrice: 12 }]
  });
});

test("an item or customer with rental rates already in the new base keeps both ladders", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await db
    .insertInto("itemRentalRate")
    .values({
      itemId: f.itemId,
      companyId: f.companyId,
      currencyCode: "CAD",
      dayRate: 55,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("customerItemRentalRate")
    .values({
      itemId: f.itemId,
      customerId: f.customerId,
      companyId: f.companyId,
      currencyCode: "CAD",
      dayRate: 50,
      createdBy: USER
    })
    .execute();
  await change(db, f.companyId, "CAD");
  const after = await f.read();
  expect({
    rentalRates: after.rentalRates,
    customerRentalRates: after.customerRentalRates
  }).toEqual({
    rentalRates: [
      { currencyCode: "CAD", dayRate: 55 },
      { currencyCode: "USD", dayRate: 40 }
    ],
    customerRentalRates: [
      { currencyCode: "CAD", dayRate: 50 },
      { currencyCode: "USD", dayRate: 35 }
    ]
  });
});

test("a save that keeps the base deletes no exchange-rate override or historical rate", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await change(db, f.companyId, "USD");
  const after = await f.read();
  expect({
    company: after.company,
    overrides: after.overrides,
    historicalRates: after.historicalRates
  }).toEqual({
    company: "USD",
    overrides: [{ currencyCode: "EUR" }],
    historicalRates: [{ code: "EUR", historicalExchangeRate: 1.1 }]
  });
});

test("the preview counts every record the keep switch keeps, bank accounts included", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  const preview = await getBaseCurrencyChangePreview(db, f.companyId);
  expect({
    customers: preview.customers,
    suppliers: preview.suppliers,
    supplierParts: preview.supplierParts,
    bankAccounts: preview.bankAccounts
  }).toEqual({ customers: 1, suppliers: 1, supplierParts: 1, bankAccounts: 1 });
});

async function createRegister(db: Db) {
  const { companyId, account, today } = await createUnbookedCompany(db);
  const { id } = await db
    .insertInto("bankAccount")
    .values({
      companyId,
      name: "Operating",
      glAccountId: account("bank"),
      currencyCode: "USD",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { companyId, id, today };
}

test("an empty company register follows the base even when supplier currencies stay put", async ({
  db
}) => {
  const { companyId } = await createRegister(db);
  expect(await getBaseCurrencyChangePreview(db, companyId)).toMatchObject({
    bankRegisters: 1,
    blockers: []
  });
  await change(db, companyId, "CAD", true);
  expect(
    await db
      .selectFrom("bankAccount")
      .select("currencyCode")
      .where("companyId", "=", companyId)
      .execute()
  ).toEqual([{ currencyCode: "CAD" }]);
});

test("a first statement that commits during a base change keeps the original currency", async ({
  db,
  connect
}) => {
  const { companyId, id, today } = await createRegister(db);
  const writer = await connect();
  const monitor = await connect();
  const [blocker, waiter] = await Promise.all([
    backendPid(db),
    backendPid(writer)
  ]);
  let changing!: Promise<void>;
  await db.transaction().execute(async (trx) => {
    await trx
      .selectFrom("bankAccount")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .forUpdate()
      .execute();
    let finished = false;
    changing = change(writer, companyId, "CAD").finally(() => {
      finished = true;
    });
    await waitUntilBlocked(monitor, blocker, waiter, () => finished);
    await trx
      .insertInto("bankStatement")
      .values({
        companyId,
        bankAccountId: id,
        startDate: today,
        endDate: today,
        createdBy: USER
      })
      .execute();
  });
  await expect(changing).rejects.toThrow("has-bank-activity");
  expect(await getBaseCurrencyChangePreview(db, companyId)).toMatchObject({
    baseCurrencyCode: "USD",
    blockers: ["has-bank-activity"]
  });
});

test("a direct write of the base currency, outside the change path, is refused", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await expect(
    db
      .updateTable("company")
      .set({ baseCurrencyCode: "CAD" })
      .where("id", "=", f.companyId)
      .execute()
  ).rejects.toThrow(/changes only through the company settings/);
  expect((await f.read()).company).toBe("USD");
});

test("a change of a company with a parent leaves the group's historical rates alone", async ({
  db
}) => {
  const f = await createTrialCompany(db);
  await change(db, f.eliminationId, "GBP");
  expect((await f.read()).historicalRates).toEqual([
    { code: "EUR", historicalExchangeRate: 1.1 }
  ]);
});
