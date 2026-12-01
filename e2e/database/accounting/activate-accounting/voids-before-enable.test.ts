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
} from "@e2e/helpers/accounting-activation";
import { locationOf, seed, unwrap, USER } from "@e2e/helpers/company";
import {
  draftServiceInvoice,
  draftSuppliesInvoice
} from "@e2e/helpers/documents";
import { handlesOf } from "@e2e/helpers/handles";
import { expect, test } from "@e2e/helpers/test";
import { parseDate } from "@internationalized/date";
import { sql } from "kysely";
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

/** Ships two parts to a second location on a warehouse transfer. */
async function shipTransferOfTwo(
  company: UnbookedCompany,
  beforePost?: (shipmentId: string) => Promise<void>
): Promise<string> {
  const warehouseId = `${company.prefix}-warehouse`;
  const warehouseTransferId = `${company.prefix}-wt`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("location")
      .values(locationOf(company, warehouseId, "Warehouse"))
      .execute();
    await trx
      .insertInto("warehouseTransfer")
      .values({
        id: warehouseTransferId,
        transferId: "WT-1",
        fromLocationId: company.locationId,
        toLocationId: warehouseId,
        status: "To Ship and Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("warehouseTransferLine")
      .values({
        transferId: warehouseTransferId,
        itemId: company.partId,
        quantity: 2,
        fromLocationId: company.locationId,
        toLocationId: warehouseId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromWarehouseTransfer",
      warehouseTransferId
    })
  ) as { id: string };
  await beforePost?.(shipment.id);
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

/** The part on hand per location, dated before the cutover. */
async function stockByLocationAtCutover(company: UnbookedCompany) {
  const rows = await company.db
    .selectFrom("itemLedger")
    .select([
      "locationId",
      (eb) => eb.fn.sum<number>("quantity").as("quantity")
    ])
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.partId)
    .where("postingDate", "<", company.cutoverDate)
    .groupBy("locationId")
    .execute();
  return Object.fromEntries(
    rows
      .filter((row) => Number(row.quantity) !== 0)
      .map((row) => [row.locationId, Number(row.quantity)])
  );
}

/**
 * `db`, which runs `afterRead` once, right after the first read of the
 * company's cutover date returns.
 */
function afterCutoverRead<T extends object>(
  db: T,
  afterRead: () => Promise<unknown>
): T {
  let fired = false;
  const wrap = (builder: object, readsCutover: boolean): object =>
    new Proxy(builder, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (typeof key === "string" && key.startsWith("execute")) {
            return (async () => {
              const result = await value.apply(target, args);
              if (readsCutover && !fired) {
                fired = true;
                await afterRead();
              }
              return result;
            })();
          }
          const next: unknown = value.apply(target, args);
          const reads =
            readsCutover ||
            (key === "select" && args.flat().includes("accountingCutoverDate"));
          return next && typeof next === "object" ? wrap(next, reads) : next;
        };
      }
    });
  return new Proxy(db, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "selectFrom") {
        return (table: unknown) => {
          const builder = value.call(target, table) as object;
          return table === "companySettings" ? wrap(builder, false) : builder;
        };
      }
      return value.bind(target);
    }
  });
}

/** Enables from a trial balance of `balances` (a credit as a negative)
 *  against retained earnings. */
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
        debit: Math.max(amount, 0),
        credit: Math.max(-amount, 0)
      })),
      ...(total === 0
        ? []
        : [
            {
              accountId: company.account("retained-earnings"),
              debit: Math.max(-total, 0),
              credit: Math.max(total, 0)
            }
          ])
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

test("a voided sales return receipt leaves the stock before it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  // With no shipment to follow, the return comes back at the item's unit
  // cost: 20, against 8 for the stock on hand.
  const salesReturnOrderId = `${company.prefix}-rma`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("itemCost")
      .set({ unitCost: 20 })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("salesReturnOrder")
      .values({
        id: salesReturnOrderId,
        salesReturnOrderId: "RMA-1",
        customerId: company.customerId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesReturnOrderLine")
      .values({
        salesReturnOrderId,
        itemId: company.partId,
        quantity: 2,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromSalesReturnOrder",
      salesReturnOrderId,
      locationId: company.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
  const returned = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("documentId", "=", receipt.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    returned.map((row) => [Number(row.quantity), Number(row.cost)])
  ).toEqual([[2, 40]]);
  await moveBeforeCutover(company);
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

/**
 * A purchase order with a line of 10 at 8 (`older`) and one of 5 at 12
 * (`newer`), and `receive`, which posts a receipt of it with the quantities
 * given per line and returns the receipt.
 */
async function purchaseOrderAtEightAndTwelve(company: UnbookedCompany) {
  const purchaseOrderId = `${company.prefix}-po-mixed`;
  const [older, newer] = await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-MIXED",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: company.locationId,
        companyId: company.companyId
      })
      .execute();
    const lines = await trx
      .insertInto("purchaseOrderLine")
      .values(
        [
          { purchaseQuantity: 10, supplierUnitPrice: 8 },
          { purchaseQuantity: 5, supplierUnitPrice: 12 }
        ].map((line) => ({
          ...line,
          purchaseOrderId,
          purchaseOrderLineType: "Part" as const,
          itemId: company.partId,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .returning(["id", "supplierUnitPrice"])
      .execute();
    return [8, 12].map(
      (price) =>
        lines.find((line) => Number(line.supplierUnitPrice) === price)!.id
    );
  });
  const receive = async (received: [string, number][]) => {
    const receipt = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId,
        locationId: company.locationId
      })
    );
    await seed(company, async (trx) => {
      for (const [lineId, receivedQuantity] of received) {
        await trx
          .updateTable("receiptLine")
          .set({ receivedQuantity })
          .where("receiptId", "=", receipt.id)
          .where("lineId", "=", lineId)
          .where("companyId", "=", company.companyId)
          .execute();
      }
    });
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-receipt",
        { type: "post", receiptId: receipt.id },
        postReceipt
      )
    );
    return receipt.id;
  };
  return { older: older!, newer: newer!, receive };
}

/**
 * Receives five parts at 8, then on a second receipt five at 12 while sending
 * the five at 8 back. Returns the second receipt.
 */
async function receiveTwelveReturningEight(
  company: UnbookedCompany
): Promise<string> {
  const { older, newer, receive } =
    await purchaseOrderAtEightAndTwelve(company);
  await receive([
    [older, 5],
    [newer, 0]
  ]);
  // The same receipt takes in five at 12 and sends back the five at 8.
  return receive([
    [older, -5],
    [newer, 5]
  ]);
}

// A live receipt whose lines net to nothing is not a void: it keeps its layer.
test("a receipt that takes in five at 12 and returns five older at 8 opens with its five at 12", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveTwelveReturningEight(company);
  await moveBeforeCutover(company);

  const inventory = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [5, 12]
  ]);
  // Neither receipt is invoiced: 40 + 60 - 40 received, not invoiced.
  await enable(company, { inventory: 60, grni: -60 });
  expect(await balances(company)).toEqual({ inventory: 60, grni: 60 });
  expect(await openLayersValue(company)).toBeCloseTo(60, 6);
});

// A company that voided one before voids took the document's date: its
// lines net to nothing on either side of the cutover, and it held the five at
// 12 at the cutover.
test("a receipt that takes in five at 12 and returns five older at 8, voided after the cutover, opens with its five at 12", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const receiptId = await receiveTwelveReturningEight(company);
  await moveBeforeCutover(company);
  const posted = await db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  const postedCosts = await db
    .selectFrom("costLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId },
      postReceipt
    )
  );
  // The void's rows, on the day it was made.
  await seed(company, async (trx) => {
    await trx
      .updateTable("itemLedger")
      .set({ postingDate: company.today })
      .where("companyId", "=", company.companyId)
      .where(
        "id",
        "not in",
        posted.map((row) => row.id)
      )
      .execute();
    await trx
      .updateTable("costLedger")
      .set({ postingDate: company.today })
      .where("companyId", "=", company.companyId)
      .where(
        "id",
        "not in",
        postedCosts.map((row) => row.id)
      )
      .execute();
  });
  const inventory = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [5, 12]
  ]);
});

// The return took the five at 8 back; its void puts them back on the
// return's date, after the five at 12 were sold.
test("a return on a negative receipt voided after newer stock was sold opens with the five at 8 it put back", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { older, newer, receive } =
    await purchaseOrderAtEightAndTwelve(company);
  await receive([
    [older, 5],
    [newer, 0]
  ]);
  await receive([
    [older, 0],
    [newer, 5]
  ]);
  const returnId = await receive([
    [older, -5],
    [newer, 0]
  ]);
  await shipFiveParts(company);
  await moveBeforeCutover(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId: returnId },
      postReceipt
    )
  );

  const inventory = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [5, 8]
  ]);
  // Nothing is invoiced: 40 + 60 received.
  await enable(company, { inventory: 40, grni: -100 });
  expect(await balances(company)).toEqual({ inventory: 40, grni: 100 });
  expect(await openLayersValue(company)).toBeCloseTo(40, 6);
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

// The void puts the five at 8 back on the return's date, before the five at
// 12 that came in and went out after it.
test("a purchase return voided after newer stock was sold opens with the five at 8 it put back", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipPurchaseReturnOf(company, 5);
  const returnDate = parseDate(company.beforeCutover)
    .subtract({ days: 1 })
    .toString();
  await seed(company, async (trx) => {
    for (const table of ["itemLedger", "costLedger", "journal"] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: returnDate })
        .where("companyId", "=", company.companyId)
        .execute();
    }
    await trx
      .updateTable("shipment")
      .set({ postingDate: returnDate })
      .where("id", "=", shipmentId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  await receiveFiveParts(company, { id: "po-1", unitPrice: 12 });
  await shipFiveParts(company);
  await seed(company, async (trx) => {
    for (const table of ["itemLedger", "costLedger", "journal"] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: company.beforeCutover })
        .where("companyId", "=", company.companyId)
        .where("postingDate", ">", returnDate)
        .execute();
    }
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  const inventory = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(inventory.map((row) => [row.quantity, row.unitCost])).toEqual([
    [5, 8]
  ]);
});

// Every movement is after the cutover. The return's void puts the five at 8
// back on the return's date, after the five at 12 were sold: the enable keeps
// the cost each posting gave.
test("a purchase return voided after newer stock was sold keeps its costs through the enable", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Two days on or after the cutover; the second may be tomorrow.
  const returnDate = company.cutoverDate;
  const saleDate = parseDate(returnDate).add({ days: 1 }).toString();
  const datePosted = async (date: string, createdAfter?: string) =>
    seed(company, async (trx) => {
      for (const table of [
        "itemLedger",
        "costLedger",
        "journal",
        "receipt",
        "shipment"
      ] as const) {
        await trx
          .updateTable(table)
          .set({ postingDate: date })
          .where("companyId", "=", company.companyId)
          .where("createdAt", ">", createdAfter ?? "-infinity")
          .execute();
      }
    });
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  const shipmentId = await shipPurchaseReturnOf(company, 5);
  await datePosted(returnDate);
  const { rows } = await sql<{
    now: string;
  }>`SELECT now()::text AS now`.execute(db);
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await shipFiveParts(company);
  await datePosted(saleDate, rows[0]!.now);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );

  await enable(company, {});
  // Received 40 + 60, returned 40 and put back, sold the 60.
  expect(await balances(company)).toEqual({
    inventory: 40,
    grni: 100,
    cogs: 60
  });
  expect(await openLayersValue(company)).toBeCloseTo(40, 6);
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

test("a transfer shipment posts on today's date, and its void before the cutover takes that date", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipTransferOfTwo(company);
  const shipment = await db
    .selectFrom("shipment")
    .select(sql<string | null>`"postingDate"::text`.as("postingDate"))
    .where("id", "=", shipmentId)
    .executeTakeFirstOrThrow();
  expect(shipment.postingDate).toBe(company.today);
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
  expect(await stockByLocationAtCutover(company)).toEqual({
    [company.locationId]: 5
  });
});

// Posted before transfer shipments took a posting date: the date is the
// day its stock left.
test("a transfer shipment posted with no posting date voids on the day its stock left", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipTransferOfTwo(company);
  await seed(company, (trx) =>
    trx
      .updateTable("shipment")
      .set({ postingDate: null })
      .where("id", "=", shipmentId)
      .execute()
  );
  await moveBeforeCutover(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  expect(await stockByLocationAtCutover(company)).toEqual({
    [company.locationId]: 5
  });
});

// Its post skips a line that names no line of the transfer, so the day is
// read from the lines it moved.
test("a transfer shipment with no posting date and a line its transfer lacks voids on the day its stock left", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipTransferOfTwo(company, (id) =>
    seed(company, async (trx) => {
      const {
        id: _id,
        createdAt: _createdAt,
        ...line
      } = await trx
        .selectFrom("shipmentLine")
        .selectAll()
        .where("shipmentId", "=", id)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("shipmentLine")
        .values({ ...line, lineId: `${company.prefix}-no-such-line` })
        .execute();
    })
  );
  await seed(company, (trx) =>
    trx
      .updateTable("shipment")
      .set({ postingDate: null })
      .where("id", "=", shipmentId)
      .execute()
  );
  await moveBeforeCutover(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  expect(await stockByLocationAtCutover(company)).toEqual({
    [company.locationId]: 5
  });
});

test("a transfer shipment with no posting date whose movements cannot be found is not voided", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await stockFive(company, 8);
  const shipmentId = await shipTransferOfTwo(company);
  // Renaming the transfer leaves its ledger rows under the old number.
  await seed(company, async (trx) => {
    await trx
      .updateTable("shipment")
      .set({ postingDate: null })
      .where("id", "=", shipmentId)
      .execute();
    await trx
      .updateTable("warehouseTransfer")
      .set({ transferId: "WT-RENAMED" })
      .where("id", "=", `${company.prefix}-wt`)
      .execute();
  });
  const stock = async () =>
    (
      await db
        .selectFrom("itemLedger")
        .select(["locationId", "quantity", "postingDate"])
        .where("companyId", "=", company.companyId)
        .orderBy("createdAt")
        .orderBy("locationId")
        .execute()
    ).map((row) => [row.locationId, Number(row.quantity), row.postingDate]);
  const before = await stock();
  const voided = await invokePosting(
    handlesOf(company.ctx),
    "post-shipment",
    { type: "void", shipmentId },
    postShipment
  );
  expect(voided.error?.status).toBe(400);
  expect(await stock()).toEqual(before);
  const shipment = await db
    .selectFrom("shipment")
    .select("status")
    .where("id", "=", shipmentId)
    .executeTakeFirstOrThrow();
  expect(shipment.status).toBe("Posted");
});

test("a shipment void is refused when accounting is set up after it reads the cutover", async ({
  db
}) => {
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
  const ledgerRows = async () =>
    (
      await db
        .selectFrom("itemLedger")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).length;
  const before = await ledgerRows();
  // The enable commits right after the void reads the cutover.
  const racing = afterCutoverRead(db, () =>
    db
      .updateTable("companySettings")
      .set({ accountingCutoverDate: company.cutoverDate })
      .where("id", "=", company.companyId)
      .execute()
  );
  const voided = await invokePosting(
    handlesOf({ ...company.ctx, db: racing }),
    "post-shipment",
    { type: "void", shipmentId },
    postShipment
  );
  expect(voided.error).not.toBeNull();
  const shipment = await db
    .selectFrom("shipment")
    .select("status")
    .where("id", "=", shipmentId)
    .executeTakeFirstOrThrow();
  expect(shipment.status).toBe("Posted");
  expect(await ledgerRows()).toBe(before);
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
