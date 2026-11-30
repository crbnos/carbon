// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A document dated before the cutover and voided before the enable opens as if
// it had never been posted: the trial balance of the prior system has no trace
// of it, the enable ties to it, and nothing of it is left in the books or in
// the cost layers.

import {
  getCutoverInventory,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import {
  activateAccounting,
  postCharge,
  postReimbursement
} from "~/modules/accounting/accounting.service";
import {
  postInventoryAdjustment,
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import {
  type AccountName,
  createUnbookedCompany,
  glBalance,
  insertEmployee,
  moveBeforeCutover,
  openLayersValue,
  postReimbursementOf,
  receiveFiveParts,
  shipFiveParts,
  type UnbookedCompany
} from "../../../helpers/accounting-activation";
import { seed, unwrap, USER } from "../../../helpers/company";
import {
  draftServiceInvoice,
  draftSuppliesInvoice
} from "../../../helpers/documents";
import { handlesOf } from "../../../helpers/handles";
import { expect, test } from "../../../helpers/test";

/** Puts 5 parts on hand at `unitCost` (a FIFO layer), before the cutover. */
async function stockFive(company: UnbookedCompany, unitCost: number) {
  await company.db
    .updateTable("itemCost")
    .set({ unitCost })
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 5,
        postingDate: company.beforeCutover
      },
      postInventoryAdjustment
    )
  );
}

/** Ships `quantity` parts back to the supplier. */
async function shipPurchaseReturnOf(
  company: UnbookedCompany,
  quantity: number
): Promise<string> {
  const purchaseReturnOrderId = `${company.prefix}-pro`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        id: purchaseReturnOrderId,
        purchaseReturnOrderId: "PRO-1",
        supplierId: company.supplierId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Ship",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseReturnOrderLine")
      .values({
        purchaseReturnOrderId,
        itemId: company.partId,
        quantity,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromPurchaseReturnOrder",
      purchaseReturnOrderId,
      locationId: company.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

/** Enables from a trial balance of `assets` against retained earnings. */
async function enable(
  company: UnbookedCompany,
  assets: Partial<Record<AccountName, number>>
) {
  await company.db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const entries = Object.entries(assets) as [AccountName, number][];
  const total = entries.reduce((sum, [, amount]) => sum + amount, 0);
  await saveOpeningTrialBalance(company.db, {
    ...args,
    userId: USER,
    lines: [
      ...entries.map(([name, amount]) => ({
        accountId: company.account(name),
        debit: amount,
        credit: 0
      })),
      {
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: total
      }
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
}

/** Every account's balance but retained earnings', leaving out the zeros. */
async function balances(company: UnbookedCompany) {
  const names = [
    "bank",
    "receivables",
    "inventory",
    "payables",
    "grni",
    "card",
    "employee-payable",
    "sales",
    "cogs",
    "travel",
    "scrap",
    "filler",
    "migration-clearing"
  ] as const satisfies AccountName[];
  const found: Partial<Record<AccountName, number>> = {};
  for (const name of names) {
    const balance = await glBalance(company, name);
    if (Math.abs(balance) > 0.00001) found[name] = balance;
  }
  return found;
}

test("a voided charge leaves nothing in the books", async ({ db }) => {
  const company = await createUnbookedCompany(db);
  const chargeId = `${company.prefix}-charge`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: "CHG-1",
        type: "Charge",
        status: "Draft",
        cardAccountId: company.account("card"),
        transactionDate: company.beforeCutover,
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values({
        chargeId,
        accountId: company.account("travel"),
        amount: 100,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  for (const type of ["post", "void"] as const) {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-charge",
        { type, chargeId },
        postCharge
      )
    );
  }
  await enable(company, { bank: 10 });
  expect(await balances(company)).toEqual({ bank: 10 });
});

test("a voided reimbursement leaves nothing in the books", async ({ db }) => {
  const company = await createUnbookedCompany(db);
  const employeeId = await insertEmployee(company);
  const reimbursementId = await postReimbursementOf(company, {
    id: "exp-1",
    employeeId,
    amount: 30,
    expenseAccountId: company.account("travel")
  });
  await moveBeforeCutover(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-reimbursement",
      { type: "void", reimbursementId },
      postReimbursement
    )
  );
  await enable(company, { bank: 10 });
  expect(await balances(company)).toEqual({ bank: 10 });
});

test("a voided receipt leaves the stock and the cost of the receipt before it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 12 });
  await moveBeforeCutover(company);
  const receipt = await db
    .selectFrom("receipt")
    .select("id")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId: receipt.id },
      postReceipt
    )
  );
  await expectFiveAtEight(company);
});

// A company that voided one before voids took the document's date.
test("a receipt voided on a date after the cutover still opens with its stock", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 12 });
  const receipt = await db
    .selectFrom("receipt")
    .select("id")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId: receipt.id },
      postReceipt
    )
  );
  await seed(company, async (trx) => {
    for (const table of ["itemLedger", "costLedger"] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: company.beforeCutover })
        .where("companyId", "=", company.companyId)
        .where("quantity", ">", 0)
        .execute();
    }
  });
  const inventory = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [10, 10]
  ]);
});

test("a voided purchase return leaves the stock and the cost it took out", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipPurchaseReturnOf(company, 3);
  await seed(company, (trx) =>
    trx
      .updateTable("shipment")
      .set({ postingDate: company.beforeCutover })
      .where("id", "=", shipmentId)
      .execute()
  );
  await moveBeforeCutover(company);
  // The void puts the units back on a layer of their own, at what they cost.
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  await expectFiveAtEight(company);
});

test("a voided shipment leaves the stock it took out", async ({ db }) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipFiveParts(company);
  await moveBeforeCutover(company);
  await seed(company, (trx) =>
    trx
      .updateTable("shipment")
      .set({ postingDate: company.beforeCutover })
      .where("id", "=", shipmentId)
      .execute()
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  await expectFiveAtEight(company);
});

test("a voided purchase invoice of stock leaves the stock and the cost before it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const invoiceId = await draftSuppliesInvoice({
    ...company,
    account: () => company.account("travel")
  } as never);
  await seed(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        accountId: null,
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 5,
        supplierUnitPrice: 12,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1
      })
      .where("invoiceId", "=", invoiceId)
      .execute()
  );
  const post = (type: "post" | "void") =>
    invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type, invoiceId },
      postPurchaseInvoice
    );
  unwrap(await post("post"));
  await moveBeforeCutover(company);
  await seed(company, (trx) =>
    trx
      .updateTable("purchaseInvoice")
      .set({ postingDate: company.beforeCutover })
      .where("id", "=", invoiceId)
      .execute()
  );
  unwrap(await post("void"));
  await expectFiveAtEight(company);
});

test("a voided sales invoice of stock leaves the stock it took out", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const invoiceId = await draftServiceInvoice(company);
  await seed(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 3,
        methodType: "Pull from Inventory"
      })
      .where("invoiceId", "=", invoiceId)
      .execute()
  );
  const post = (type: "post" | "void") =>
    invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type, invoiceId },
      postSalesInvoice
    );
  unwrap(await post("post"));
  await moveBeforeCutover(company);
  unwrap(await post("void"));
  await expectFiveAtEight(company);
});

/** The books, the stock and the layers hold 5 parts at 8 and nothing else. */
async function expectFiveAtEight(company: UnbookedCompany) {
  const inventory = await getCutoverInventory(company.db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [5, 8]
  ]);
  await enable(company, { inventory: 40 });
  expect(await balances(company)).toEqual({ inventory: 40 });
  expect(await openLayersValue(company)).toBeCloseTo(40, 6);
}
