// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An invoice with no purchase order that bills a serial or batch item leaves
// its receipt in Draft, for its numbers. The invoice books the cost to work in
// process and writes the cost layer; the receipt brings the units in and moves
// the cost to inventory.

import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createCompany,
  seedBatch,
  stampCutover,
  USER,
  unwrap
} from "@tests/helpers/company";
import { type Db, withoutTriggers } from "@tests/helpers/database";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  deleteReceipt,
  deleteReceiptLine,
  postReceipt,
  setReceiptLineBatch,
  setReceiptLineSerial,
  splitReceiptLine,
  updateReceipt,
  updateReceiptLines
} from "~/modules/inventory/inventory.server";
import {
  decideDocumentForceDelete,
  postPurchaseInvoice,
  requestDocumentForceDelete,
  voidPurchaseInvoice
} from "~/modules/invoicing/invoicing.server";

type Client = Parameters<typeof callersOf>[1];

const TRACKED = { batch: "Batch", serial: "Serial" } as const;

async function setUp(db: Db, client: Client) {
  const f = await createCompany(db);
  const items = {
    stock: f.partId,
    batch: `${f.prefix}-batch`,
    serial: `${f.prefix}-serial`
  };
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        (["batch", "serial"] as const).map((key) => ({
          id: items[key],
          readableId: `${f.prefix}-${key}`,
          name: key,
          type: "Part" as const,
          itemTrackingType: TRACKED[key],
          replenishmentSystem: "Buy" as const,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const as = callersOf(f, client);
  return {
    f,
    items,
    invoicing: as.employee({ invoicing: "all" }),
    inventory: as.employee({ inventory: "all" }),
    as
  };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

type Line = {
  itemId: string;
  quantity: number;
  price: number;
  locationId?: string | null;
};

async function draftInvoice({ f }: Setup, lines: Line[], shipping = 0) {
  const invoiceId = `${f.prefix}-invoice`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        dateIssued: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({
        id: invoiceId,
        supplierShippingCost: shipping,
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        lines.map((line) => ({
          invoiceId,
          invoiceLineType: "Part" as const,
          itemId: line.itemId,
          quantity: line.quantity,
          supplierUnitPrice: line.price,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          purchaseUnitOfMeasureCode: "EA",
          locationId:
            line.locationId === undefined ? f.locationId : line.locationId,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return invoiceId;
}

/** Posts an invoice as the post dialog does for tracked items, and returns it
 *  with the receipt it left in Draft. */
async function postInvoice(
  setup: Setup,
  lines: Line[],
  { shipping = 0, skipReceiptPost = true } = {}
) {
  const invoiceId = await draftInvoice(setup, lines, shipping);
  const posted = unwrap(
    await postPurchaseInvoice(setup.invoicing, { invoiceId, skipReceiptPost })
  );
  return { invoiceId, receiptId: posted.receiptId! };
}

const lineOf = (f: Company, receiptId: string, itemId: string) =>
  f.db
    .selectFrom("receiptLine")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("receiptId", "=", receiptId)
    .where("itemId", "=", itemId)
    .executeTakeFirstOrThrow();

async function enterBatch(
  { f, items, inventory }: Setup,
  receiptId: string,
  quantity: number,
  batchNumber = "LOT-1"
) {
  const line = await lineOf(f, receiptId, items.batch);
  unwrap(
    await setReceiptLineBatch(inventory, {
      receiptId,
      receiptLineId: line.id,
      batchNumber,
      quantity
    })
  );
}

async function enterSerials(
  { f, items, inventory }: Setup,
  receiptId: string,
  serials: string[]
) {
  const line = await lineOf(f, receiptId, items.serial);
  for (const [index, serialNumber] of serials.entries()) {
    unwrap(
      await setReceiptLineSerial(inventory, {
        receiptId,
        receiptLineId: line.id,
        serialNumber,
        index
      })
    );
  }
}

/** The GL balances, stock, units and receipt the invoice has left. */
async function stateOf({ f, items }: Setup, receiptId: string) {
  const [balances, stock, units, layers, receipt] = await Promise.all([
    f.db
      .selectFrom("journalLine as line")
      .innerJoin("journal", (join) =>
        join
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select([
        "line.accountId",
        sql<number>`sum("line"."amount")::float`.as("balance")
      ])
      .where("line.companyId", "=", f.companyId)
      .where("journal.status", "in", ["Provisional", "Posted"])
      .groupBy("line.accountId")
      .execute(),
    f.db
      .selectFrom("itemLedger")
      .select(["itemId", sql<number>`sum("quantity")::float`.as("quantity")])
      .where("companyId", "=", f.companyId)
      .groupBy("itemId")
      .execute(),
    f.db
      .selectFrom("trackedEntity")
      .select([
        "readableId",
        "status",
        sql<number>`"quantity"::float`.as("qty")
      ])
      .where("companyId", "=", f.companyId)
      .orderBy("readableId")
      .execute(),
    f.db
      .selectFrom("costLedger")
      .select([
        sql<number>`count(*)::int`.as("count"),
        sql<number>`sum("remainingQuantity")::float`.as("open")
      ])
      .where("companyId", "=", f.companyId)
      .where("quantity", ">", 0)
      .executeTakeFirstOrThrow(),
    f.db
      .selectFrom("receipt")
      .select(["status", "postingDate"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", receiptId)
      .executeTakeFirstOrThrow()
  ]);
  const balance = (name: Parameters<Company["account"]>[0]) =>
    balances.find((row) => row.accountId === f.account(name))?.balance ?? 0;
  const onHand = (itemId: string) =>
    stock.find((row) => row.itemId === itemId)?.quantity ?? 0;
  return {
    gl: {
      inventory: balance("inventory"),
      wip: balance("wip"),
      payables: balance("payables")
    },
    onHand: {
      stock: onHand(items.stock),
      batch: onHand(items.batch),
      serial: onHand(items.serial)
    },
    units: units.map((unit) => `${unit.readableId} ${unit.status} ${unit.qty}`),
    layers: layers.count,
    /** Units a cost layer still holds. */
    open: layers.open,
    variance: balance("adjustment-variance"),
    receipt: receipt.status
  };
}

/** 4 of a batch at 5, 2 serials at 100 and 3 stocked parts at 10: 250. */
const mixed = ({ items }: Setup): Line[] => [
  { itemId: items.batch, quantity: 4, price: 5 },
  { itemId: items.serial, quantity: 2, price: 100 },
  { itemId: items.stock, quantity: 3, price: 10 }
];

const RECEIVED = {
  gl: { inventory: 250, wip: 0, payables: 250 },
  onHand: { stock: 3, batch: 4, serial: 2 },
  units: ["LOT-1 Available 4", "SN-1 Available 1", "SN-2 Available 1"],
  layers: 3,
  open: 9,
  variance: 0,
  receipt: "Posted"
};

async function receiveMixed(setup: Setup) {
  const { invoiceId, receiptId } = await postInvoice(setup, mixed(setup));
  await enterBatch(setup, receiptId, 4);
  await enterSerials(setup, receiptId, ["SN-1", "SN-2"]);
  unwrap(await postReceipt(setup.inventory, { receiptId }));
  return { invoiceId, receiptId };
}

test("a receipt an invoice left in Draft brings in its units and moves their cost from WIP to inventory", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { receiptId } = await postInvoice(setup, mixed(setup));
  expect(await stateOf(setup, receiptId)).toEqual({
    gl: { inventory: 0, wip: 250, payables: 250 },
    onHand: { stock: 0, batch: 0, serial: 0 },
    units: [],
    layers: 3,
    open: 9,
    variance: 0,
    receipt: "Draft"
  });

  await enterBatch(setup, receiptId, 4);
  await enterSerials(setup, receiptId, ["SN-1", "SN-2"]);
  unwrap(await postReceipt(setup.inventory, { receiptId }));

  expect(await stateOf(setup, receiptId)).toEqual(RECEIVED);
});

test("a receipt an earlier post left Pending posts again", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { receiptId } = await postInvoice(setup, mixed(setup));
  await enterBatch(setup, receiptId, 4);
  await enterSerials(setup, receiptId, ["SN-1", "SN-2"]);
  await setup.f.db
    .updateTable("receipt")
    .set({ status: "Pending" })
    .where("id", "=", receiptId)
    .where("companyId", "=", setup.f.companyId)
    .execute();

  unwrap(await postReceipt(setup.inventory, { receiptId }));

  expect(await stateOf(setup, receiptId)).toEqual(RECEIVED);
});

test("receiving less than the invoice bills is refused and leaves the receipt in Draft", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 }
  ]);
  const line = await lineOf(f, receiptId, items.batch);
  unwrap(
    await updateReceiptLines(inventory, {
      ids: [line.id],
      field: "receivedQuantity",
      value: "3"
    })
  );
  await enterBatch(setup, receiptId, 3);

  const posted = await postReceipt(inventory, { receiptId });

  expect(posted.isErr() && posted.error.message).toBe(
    `${f.prefix}-batch: the invoice bills 4 and this receipt receives 3. Receive the invoiced quantity, or void the invoice and enter what arrived.`
  );
  expect(await stateOf(setup, receiptId)).toMatchObject({
    gl: { inventory: 0, wip: 20, payables: 20 },
    onHand: { batch: 0 },
    receipt: "Draft"
  });
});

test("a batch line with no batch number is refused", async ({ db, client }) => {
  const setup = await setUp(db, client);
  const { receiptId } = await postInvoice(setup, [
    { itemId: setup.items.batch, quantity: 4, price: 5 }
  ]);

  const posted = await postReceipt(setup.inventory, { receiptId });

  expect(posted.isErr() && posted.error.message).toBe(
    `Enter the batch number of ${setup.f.prefix}-batch`
  );
});

test("the receipt of a voided invoice is refused, and can be deleted", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, receiptId } = await postInvoice(setup, [
    { itemId: setup.items.batch, quantity: 4, price: 5 }
  ]);
  await enterBatch(setup, receiptId, 4);
  unwrap(await voidPurchaseInvoice(setup.invoicing, { invoiceId }));

  const posted = await postReceipt(setup.inventory, { receiptId });

  expect(posted.isErr() && posted.error.message).toBe(
    "Invoice INV-1 is voided. Delete this receipt."
  );
  expect(await stateOf(setup, receiptId)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    onHand: { batch: 0 }
  });
  unwrap(await deleteReceipt(setup.inventory, { receiptId }));
});

test("voiding the invoice takes its posted receipt back", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, receiptId } = await receiveMixed(setup);

  unwrap(await voidPurchaseInvoice(setup.invoicing, { invoiceId }));

  expect(await stateOf(setup, receiptId)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    onHand: { stock: 0, batch: 0, serial: 0 },
    units: ["LOT-1 Consumed 0", "SN-1 Consumed 0", "SN-2 Consumed 0"],
    receipt: "Voided"
  });
});

/** Takes one out with no journal, of the batch or serial `number` if given, so
 *  voiding its receipt is refused. */
async function useStock({ f }: Setup, itemId: string, number?: string) {
  const unit = number
    ? await f.db
        .selectFrom("trackedEntity")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("readableId", "=", number)
        .executeTakeFirstOrThrow()
    : null;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("itemLedger")
      .values({
        itemId,
        quantity: -1,
        locationId: f.locationId,
        entryType: "Negative Adjmt.",
        trackedEntityId: unit?.id ?? null,
        postingDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
}

test("voiding the invoice is refused once a received unit has left", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, receiptId } = await receiveMixed(setup);
  await useStock(setup, setup.items.serial, "SN-1");

  const voided = await voidPurchaseInvoice(setup.invoicing, { invoiceId });

  expect(voided.isErr() && voided.error.message).toBe(
    "Cannot void: stock received for this invoice was moved, picked or shipped since. Move it back to where it was received, or ask an Admin to Force Delete the invoice."
  );
  expect(await stateOf(setup, receiptId)).toMatchObject({
    gl: RECEIVED.gl,
    receipt: "Posted"
  });
});

async function admins({ f }: Setup) {
  const requester = `${f.prefix}-requester`;
  const approver = `${f.prefix}-approver`;
  const adminType = `${f.prefix}-admin`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values(
        [requester, approver].map((id) => ({
          id,
          email: `${id}@example.com`,
          active: true
        }))
      )
      .execute();
    await trx
      .insertInto("employeeType")
      .values({
        id: adminType,
        name: adminType,
        systemType: "Admin",
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [requester, approver].map((id) => ({
          id,
          employeeTypeId: adminType,
          companyId: f.companyId,
          active: true
        }))
      )
      .execute();
  });
  return { requester, approver };
}

async function requestForceDelete(
  setup: Setup,
  document: {
    documentType: "purchaseInvoice" | "receipt";
    documentId: string;
    confirmation: string;
  }
) {
  const admin = await admins(setup);
  const access = { invoicing: "all", inventory: "all" } as const;
  const requested = await requestDocumentForceDelete(
    setup.as.employee(access, { userId: admin.requester }),
    { ...document, reason: "Entered twice", approverId: admin.approver }
  );
  return {
    requested,
    approver: setup.as.employee(access, { userId: admin.approver })
  };
}

async function forceDeleteInvoice(setup: Setup, invoiceId: string) {
  const { requested, approver } = await requestForceDelete(setup, {
    documentType: "purchaseInvoice",
    documentId: invoiceId,
    confirmation: "INV-1"
  });
  unwrap(
    await decideDocumentForceDelete(approver, {
      documentType: "purchaseInvoice",
      requestId: unwrap(requested).requestId,
      decision: "approve"
    })
  );
}

test("force deleting the invoice after a unit has left still takes every unit out", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, receiptId } = await receiveMixed(setup);
  await useStock(setup, setup.items.stock);

  await forceDeleteInvoice(setup, invoiceId);

  expect(await stateOf(setup, receiptId)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    variance: 0,
    onHand: { stock: -1, batch: 0, serial: 0 },
    units: ["LOT-1 Consumed 0", "SN-1 Consumed 0", "SN-2 Consumed 0"],
    receipt: "Voided"
  });
});

test("force deleting the receipt is refused: its cost is its invoice's", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { receiptId } = await receiveMixed(setup);
  const { receiptId: number } = await setup.f.db
    .selectFrom("receipt")
    .select("receiptId")
    .where("id", "=", receiptId)
    .where("companyId", "=", setup.f.companyId)
    .executeTakeFirstOrThrow();

  const { requested } = await requestForceDelete(setup, {
    documentType: "receipt",
    documentId: receiptId,
    confirmation: number
  });

  expect(requested.isErr() && requested.error.message).toBe(
    `${number} received the goods of purchase invoice INV-1. Void or Force Delete the invoice instead: its receipts go with it.`
  );
});

test("after the cutover, the receipt of an invoice from before it is refused", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { invoiceId, receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 }
  ]);
  await enterBatch(setup, receiptId, 4);
  await f.db
    .updateTable("purchaseInvoice")
    .set({ postingDate: f.beforeCutover })
    .where("id", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .execute();
  await stampCutover(f);

  const posted = await postReceipt(inventory, { receiptId });

  expect(posted.isErr() && posted.error.message).toBe(
    "This receipt's invoice is from before your accounting cutover. Bring the stock in with an inventory adjustment, then delete this receipt."
  );
  expect(await stateOf(setup, receiptId)).toMatchObject({
    onHand: { batch: 0 },
    receipt: "Draft"
  });
});

test.for([1, 3])(
  "an Average item's cost and WIP come out exact across %i receipt lines",
  async (lineCount, { db, client }) => {
    const setup = await setUp(db, client);
    const { f, items } = setup;
    await f.db
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 1 })
      .where("itemId", "=", items.batch)
      .where("companyId", "=", f.companyId)
      .execute();
    // 3 units at 3.33333, and 1 of freight on the invoice: 10.99999 in all.
    const { invoiceId, receiptId } = await postInvoice(
      setup,
      [{ itemId: items.batch, quantity: 3, price: 3.33333 }],
      { shipping: 1 }
    );
    await enterBatch(setup, receiptId, 3);
    if (lineCount === 3) {
      const line = await lineOf(f, receiptId, items.batch);
      const split = () =>
        splitReceiptLine(setup.inventory, {
          receiptId,
          receiptLineId: line.id,
          locationId: f.locationId,
          quantity: 1
        });
      unwrap(await split());
      unwrap(await split());
    }

    unwrap(await postReceipt(setup.inventory, { receiptId }));

    const { gl } = await stateOf(setup, receiptId);
    expect(gl).toEqual({ inventory: 10.99999, wip: 0, payables: 10.99999 });
    const cost = await f.db
      .selectFrom("itemCost")
      .select("unitCost")
      .where("itemId", "=", items.batch)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    expect(cost.unitCost).toBeCloseTo(3.66666, 4);
    unwrap(await voidPurchaseInvoice(setup.invoicing, { invoiceId }));
    expect((await stateOf(setup, receiptId)).gl).toEqual({
      inventory: 0,
      wip: 0,
      payables: 0
    });
  }
);

/** Bills 4 of a batch at 5 at one location and more at another (6 at 5), and
 *  receives the 4. */
async function receiveOneOfTwo(
  setup: Setup,
  other = { quantity: 6, price: 5 }
) {
  const { f, items } = setup;
  const { invoiceId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 },
    { itemId: items.batch, ...other, locationId: f.otherLocationId }
  ]);
  const receipts = await f.db
    .selectFrom("receipt")
    .select(["id", "locationId"])
    .where("companyId", "=", f.companyId)
    .execute();
  const at = (locationId: string) =>
    receipts.find((receipt) => receipt.locationId === locationId)!.id;
  const posted = at(f.locationId);
  await enterBatch(setup, posted, 4);
  unwrap(await postReceipt(setup.inventory, { receiptId: posted }));
  return { invoiceId, posted, draft: at(f.otherLocationId) };
}

test("with one receipt per location, voiding takes back the posted one and leaves the other to delete", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, posted, draft } = await receiveOneOfTwo(setup);
  expect(await stateOf(setup, posted)).toMatchObject({
    gl: { inventory: 20, wip: 30, payables: 50 },
    onHand: { batch: 4 },
    receipt: "Posted"
  });

  unwrap(await voidPurchaseInvoice(setup.invoicing, { invoiceId }));

  expect(await stateOf(setup, posted)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    onHand: { batch: 0 },
    receipt: "Voided"
  });
  expect((await stateOf(setup, draft)).receipt).toBe("Draft");
});

test("voiding two posted receipts keeps each location's journal and batch on its own receipt", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f } = setup;
  const { invoiceId, posted, draft } = await receiveOneOfTwo(setup);
  await enterBatch(setup, draft, 6, "LOT-2");
  unwrap(await postReceipt(setup.inventory, { receiptId: draft }));

  unwrap(await voidPurchaseInvoice(setup.invoicing, { invoiceId }));

  const reversed = await db
    .selectFrom("receipt as r")
    .innerJoin("journalLine as l", "l.documentId", "r.id")
    .innerJoin("journal as j", "j.id", "l.journalId")
    .innerJoin("trackedActivity as a", "a.sourceDocumentId", "r.id")
    .innerJoin("trackedActivityInput as i", "i.trackedActivityId", "a.id")
    .innerJoin("trackedEntity as t", "t.id", "i.trackedEntityId")
    .select([
      "r.id",
      "r.receiptId",
      "r.status",
      "j.description",
      "l.amount",
      "a.sourceDocumentReadableId",
      "t.readableId",
      "i.quantity"
    ])
    .where("r.companyId", "=", f.companyId)
    .where("l.companyId", "=", f.companyId)
    .where("j.companyId", "=", f.companyId)
    .where("a.companyId", "=", f.companyId)
    .where("i.companyId", "=", f.companyId)
    .where("t.companyId", "=", f.companyId)
    .where("a.type", "=", "Void Receipt")
    .where("l.documentType", "=", "Receipt")
    .where("l.accountId", "=", f.account("inventory"))
    .where("l.amount", "<", 0)
    .orderBy("t.readableId")
    .execute();
  expect(
    reversed.map(({ id, amount, readableId, quantity }) => [
      id,
      amount,
      readableId,
      quantity
    ])
  ).toEqual([
    [posted, -20, "LOT-1", 4],
    [draft, -30, "LOT-2", 6]
  ]);
  for (const receipt of reversed) {
    expect(receipt).toMatchObject({
      status: "Voided",
      description: `VOID Purchase Receipt ${receipt.receiptId}`,
      sourceDocumentReadableId: receipt.receiptId
    });
  }
  expect(await stateOf(setup, posted)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    onHand: { batch: 0 },
    units: ["LOT-1 Consumed 0", "LOT-2 Consumed 0"]
  });
});

test("force deleting an invoice with a receipt still in Draft leaves no cost layer open for its goods", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { invoiceId, posted } = await receiveOneOfTwo(setup);
  await useStock(setup, setup.items.batch, "LOT-1");

  await forceDeleteInvoice(setup, invoiceId);

  expect(await stateOf(setup, posted)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    variance: 0,
    open: 0
  });
});

test.for([
  { draft: "the same quantity at another price", quantity: 4, price: 9 },
  { draft: "another quantity at the same cost", quantity: 2, price: 10 },
  { draft: "a line split in two", quantity: 6, price: 5, split: 1 }
])(
  "force deleting closes the layer of the goods still in Draft, not the received one: $draft",
  async ({ quantity, price, split }, { db, client }) => {
    const setup = await setUp(db, client);
    const { f, items, inventory } = setup;
    const { invoiceId, posted, draft } = await receiveOneOfTwo(setup, {
      quantity,
      price
    });
    if (split) {
      const line = await lineOf(f, draft, items.batch);
      unwrap(
        await splitReceiptLine(inventory, {
          receiptId: draft,
          receiptLineId: line.id,
          locationId: f.otherLocationId,
          quantity: split
        })
      );
    }
    // Layers are read by id, which is random: the received one (4 at 5) first.
    await f.db
      .updateTable("costLedger")
      .set({ id: `0-${f.prefix}` })
      .where("companyId", "=", f.companyId)
      .where("quantity", "=", 4)
      .where("cost", "=", 20)
      .execute();
    await useStock(setup, items.batch, "LOT-1");

    await forceDeleteInvoice(setup, invoiceId);

    expect(await stateOf(setup, posted)).toMatchObject({
      gl: { inventory: 0, wip: 0, payables: 0 },
      variance: 0,
      open: 0
    });
  }
);

test("force deleting leaves an order line's price adjustment out of the goods still in Draft", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items } = setup;
  const { invoiceId } = await receiveOneOfTwo(setup);
  // What billing 6 received on an order at 5 more than the order adds to
  // their layer: the quantity and cost of the 6 still in Draft.
  const layer = {
    itemId: items.batch,
    itemLedgerType: "Purchase",
    costLedgerType: "Direct Cost",
    quantity: 6,
    remainingQuantity: 6,
    postingDate: f.today,
    companyId: f.companyId
  } as const;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("costLedger")
      .values([
        {
          ...layer,
          id: `1-${f.prefix}`,
          adjustment: false,
          documentType: "Purchase Receipt",
          documentId: `${f.prefix}-order-receipt`,
          cost: 48
        },
        {
          ...layer,
          id: `0-${f.prefix}`,
          adjustment: true,
          appliesToCostLedgerId: `1-${f.prefix}`,
          documentType: "Purchase Invoice",
          documentId: invoiceId,
          cost: 30
        }
      ])
      .execute();
  });
  await useStock(setup, items.batch, "LOT-1");

  await forceDeleteInvoice(setup, invoiceId);

  const draftLayer = await f.db
    .selectFrom("costLedger")
    .select("remainingQuantity")
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", invoiceId)
    .where("adjustment", "=", false)
    .where("cost", "=", 30)
    .executeTakeFirstOrThrow();
  expect(draftLayer.remainingQuantity).toBe(0);
});

test("while its invoice stands, the Draft receipt keeps its lines, source and location", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { invoiceId, receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 }
  ]);
  const line = await lineOf(f, receiptId, items.batch);

  const deleted = await deleteReceipt(inventory, { receiptId });
  expect(deleted.isErr() && deleted.error.message).toBe(
    "This receipt brings in goods billed on purchase invoice INV-1. Post it, or void the invoice first."
  );
  const lineDeleted = await deleteReceiptLine(inventory, {
    receiptLineId: line.id
  });
  expect(lineDeleted.isErr() && lineDeleted.error.message).toBe(
    "This receipt brings in goods billed on purchase invoice INV-1. Post it, or void the invoice first."
  );
  const moved = await updateReceipt(inventory, {
    id: receiptId,
    receiptId: "RE-1",
    sourceDocument: "Purchase Invoice",
    sourceDocumentId: invoiceId,
    locationId: f.otherLocationId
  });
  expect(moved.isErr() && moved.error.message).toBe(
    "This receipt brings in goods billed on purchase invoice INV-1. Post it, or void the invoice first."
  );

  await enterBatch(setup, receiptId, 4);
  unwrap(await postReceipt(inventory, { receiptId }));
});

test("a line split off a Draft receipt line can be deleted again", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 }
  ]);
  const line = await lineOf(f, receiptId, items.batch);
  unwrap(
    await splitReceiptLine(inventory, {
      receiptId,
      receiptLineId: line.id,
      locationId: f.locationId,
      quantity: 1
    })
  );

  unwrap(await deleteReceiptLine(inventory, { receiptLineId: line.id }));
});

test("a receipt line that is gone is refused, not left in WIP", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 },
    { itemId: items.stock, quantity: 3, price: 10 }
  ]);
  await enterBatch(setup, receiptId, 4);
  const line = await lineOf(f, receiptId, items.stock);
  await f.db
    .deleteFrom("receiptLine")
    .where("id", "=", line.id)
    .where("companyId", "=", f.companyId)
    .execute();

  const posted = await postReceipt(inventory, { receiptId });

  expect(posted.isErr() && posted.error.message).toBe(
    `${f.prefix}-PART: the invoice bills 3 and this receipt receives 0. Receive the invoiced quantity, or void the invoice and enter what arrived.`
  );
});

test("an invoice whose goods wait for a receipt needs a location on their lines", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, invoicing } = setup;
  const invoiceId = await draftInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 },
    { itemId: items.stock, quantity: 3, price: 10, locationId: null }
  ]);

  const posted = await postPurchaseInvoice(invoicing, {
    invoiceId,
    skipReceiptPost: true
  });

  expect(posted.isErr() && posted.error.message).toBe(
    `${f.prefix}-PART: set a location on its line, so it can be received.`
  );
  const invoice = await f.db
    .selectFrom("purchaseInvoice")
    .select("status")
    .where("id", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(invoice.status).toBe("Draft");
});

test("a line billed with no location never had a receipt, so it holds back no other", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { invoiceId, receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 },
    { itemId: items.stock, quantity: 3, price: 10 }
  ]);
  await enterBatch(setup, receiptId, 4);
  // As an invoice posted before a location was required left it.
  const line = await lineOf(f, receiptId, items.stock);
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .deleteFrom("receiptLine")
      .where("id", "=", line.id)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("purchaseInvoiceLine")
      .set({ locationId: null })
      .where("invoiceId", "=", invoiceId)
      .where("itemId", "=", items.stock)
      .where("companyId", "=", f.companyId)
      .execute();
  });

  unwrap(await postReceipt(inventory, { receiptId }));
});

test("a receipt that waits on its invoice's void is refused once the void commits", async ({
  db,
  client,
  connect
}) => {
  const setup = await setUp(db, client);
  const { f, items, inventory } = setup;
  const { invoiceId, receiptId } = await postInvoice(setup, [
    { itemId: items.batch, quantity: 4, price: 5 }
  ]);
  await enterBatch(setup, receiptId, 4);
  const holder = await connect();
  const monitor = await connect();

  const { posting } = await holder.transaction().execute(async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      .set({ status: "Voided" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .execute();
    let settled = false;
    const posting = postReceipt(inventory, { receiptId }).finally(() => {
      settled = true;
    });
    await waitUntilAnyBlockedBy(monitor, await backendPid(trx), () => settled);
    return { posting };
  });
  const posted = await posting;

  expect(posted.isErr() && posted.error.message).toBe(
    "Invoice INV-1 is voided. Delete this receipt."
  );
  expect(await stateOf(setup, receiptId)).toMatchObject({
    onHand: { batch: 0 },
    receipt: "Draft"
  });
});

test("voiding an invoice voids the receipt it posted with", async ({
  db,
  client
}) => {
  const setup = await setUp(db, client);
  const { f, items, invoicing } = setup;
  const { invoiceId } = await postInvoice(
    setup,
    [{ itemId: items.stock, quantity: 3, price: 10 }],
    { skipReceiptPost: false }
  );
  const receipt = await f.db
    .selectFrom("receipt")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(await stateOf(setup, receipt.id)).toMatchObject({
    gl: { inventory: 30, payables: 30 },
    onHand: { stock: 3 },
    receipt: "Posted"
  });

  unwrap(await voidPurchaseInvoice(invoicing, { invoiceId }));

  expect(await stateOf(setup, receipt.id)).toMatchObject({
    gl: { inventory: 0, wip: 0, payables: 0 },
    onHand: { stock: 0 },
    receipt: "Voided"
  });
});
