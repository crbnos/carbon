// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Two posts, or two voids, of one receipt, shipment or purchase invoice at
// once: a double click, two tabs, an API retry. The claim before the posting
// lets a second request through on a Pending document, so each test holds the
// document's row from a third connection until both requests wait on it,
// then lets them go. The document must be posted, or voided, exactly once.
// The purchase invoice's operation is tested on its own too: its claim, and a
// failure after its post has committed.

import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import { postPurchaseInvoice as postPurchaseInvoiceOperation } from "~/modules/invoicing/invoicing.server";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import { type Company, seed, USER, unwrap } from "../../helpers/company";
import { type Connect } from "../../helpers/database";
import {
  copyDraftReceipt,
  draftReceiptFromPurchaseOrder,
  stockPart
} from "../../helpers/documents";
import { handlesOf } from "../../helpers/handles";
import { deadlocked, race, raceRounds, raceTimeout } from "../../helpers/race";
import { localServiceRoleClient } from "../../helpers/supabase";
import { expect, test } from "../../helpers/test";

const client = localServiceRoleClient();

/**
 * The operation's context: the system on behalf of the test user, over the
 * local PostgREST. With `failAfterPost`, its system client fails the company
 * settings read: the operation's first step after the post has committed,
 * which decides whether to update purchase prices.
 */
function operationContext(company: Company, { failAfterPost = false } = {}) {
  const system = failAfterPost
    ? new Proxy(client, {
        get(target, key, receiver) {
          if (key !== "from") return Reflect.get(target, key, receiver);
          return (table: string) => {
            if (table === "companySettings") {
              throw new Error("The company settings read failed");
            }
            return target.from(table as never);
          };
        }
      })
    : client;
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client,
    system: () => system,
    pg: () => company.db,
    kv: () => {
      throw new Error("No post operation reads the cache");
    }
  });
}

type Document = "receipt" | "shipment" | "purchaseInvoice";
type Outcome = { data: unknown; error: { message: string } | null };

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function backendPid(db: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(db);
  return rows[0]!.pid;
}

/** How many connections wait on `blockerPid`, directly or behind another waiter. */
async function waitingBehind(db: Kysely<KyselyDatabase>, blockerPid: number) {
  const { rows } = await sql<{ waiting: number }>`
    WITH RECURSIVE chain(pid) AS (
      SELECT ${blockerPid}::int
      UNION
      SELECT a.pid FROM pg_stat_activity a
      JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
    )
    SELECT (count(*) - 1)::int AS waiting FROM chain
  `.execute(db);
  return rows[0]?.waiting ?? 0;
}

/**
 * Runs `request` twice, on two connections, while a third holds the
 * document's row FOR NO KEY UPDATE: every lock and status write on the row
 * waits, an FK check on it does not. Released once both requests wait on it
 * (or one has already returned), so both have read the document by then.
 */
async function twoAtOnce(
  connect: Connect,
  company: Company,
  document: { table: Document; id: string },
  request: (handles: ReturnType<typeof handlesOf>) => Promise<Outcome>
): Promise<Outcome[]> {
  const holder = await connect();
  const second = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let holding: Promise<void> | undefined;
  try {
    const holderPid = await backendPid(holder);
    holding = holder.transaction().execute(async (trx) => {
      await sql`SELECT id FROM ${sql.table(document.table)} WHERE id = ${document.id} FOR NO KEY UPDATE`.execute(
        trx
      );
      held.resolve();
      await release.promise;
    });
    void holding.catch(() => {});
    await Promise.race([held.promise, holding]);

    let settled = 0;
    const requests = [
      request(handlesOf(company.ctx)),
      request(handlesOf({ ...company.ctx, db: second }))
    ].map((running) =>
      running.then(
        (outcome) => {
          settled++;
          return outcome;
        },
        (thrown: unknown) => {
          settled++;
          return {
            data: null,
            error: {
              message: thrown instanceof Error ? thrown.message : String(thrown)
            }
          };
        }
      )
    );

    const deadline = performance.now() + 30_000;
    while ((await waitingBehind(monitor, holderPid)) + settled < 2) {
      if (performance.now() > deadline) {
        throw new Error("Expected both requests to wait on the document");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    release.resolve();
    await holding;
    return await Promise.all(requests);
  } finally {
    release.resolve();
    await holding?.catch(() => {});
  }
}

const receiptPosting =
  (type: "post" | "void", receiptId: string) =>
  (handles: ReturnType<typeof handlesOf>) =>
    invokePosting(handles, "post-receipt", { type, receiptId }, postReceipt);

const shipmentPosting =
  (type: "post" | "void", shipmentId: string) =>
  (handles: ReturnType<typeof handlesOf>) =>
    invokePosting(handles, "post-shipment", { type, shipmentId }, postShipment);

/** As the postReceipt and postShipment operations leave it: both claims pass on Pending. */
async function claim(company: Company, table: Document, id: string) {
  await company.db
    .updateTable(table)
    .set({ status: "Pending" })
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .execute();
}

async function statusOf(company: Company, table: Document, id: string) {
  const row = await company.db
    .selectFrom(table)
    .select("status")
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return row.status;
}

/**
 * What the document left behind: its status, the stock it moved at the
 * fixture's location and its journal lines. A transfer writes both legs under
 * one document, so the location keeps the in-transit leg out of the sum.
 */
async function effectOf(company: Company, table: Document, documentId: string) {
  const ledger = await company.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<string>("quantity").as("quantity"))
    .where("documentId", "=", documentId)
    .where("locationId", "=", company.locationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const journal = await company.db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.countAll<string>().as("lines"))
    .where("documentId", "=", documentId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return {
    status: await statusOf(company, table, documentId),
    stock: Number(ledger.quantity ?? 0),
    journalLines: Number(journal.lines)
  };
}

const succeeded = (outcomes: Outcome[]) =>
  outcomes.filter((outcome) => !outcome.error).length;

/** A Draft receipt of two parts, at the fixture's location, of a transfer whose line has shipped. */
async function draftTransferReceipt(company: Company, key: string) {
  const warehouseTransferId = `${company.prefix}-transfer-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("warehouseTransfer")
      .values({
        id: warehouseTransferId,
        transferId: `WT-${key}`,
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        status: "To Receive",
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
        shippedQuantity: 2,
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromInboundTransfer",
      warehouseTransferId
    })
  );
  return receipt.id;
}

/** A Draft shipment of four parts on a new sales order. */
async function draftSalesOrderShipment(company: Company, key: string) {
  const salesOrderId = `${company.prefix}-so-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 4,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: company.locationId
    })
  );
  return shipment.id;
}

/** A Draft shipment of three parts back to the supplier on a new purchase order. */
async function draftPurchaseOrderShipment(company: Company, key: string) {
  const purchaseOrderId = `${company.prefix}-po-ship-${key}`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-SHIP-${key}`,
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
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 3,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  return shipment.id;
}

/** A Draft shipment of two parts from the fixture's location to the other one. */
async function draftTransferShipment(company: Company, key: string) {
  const warehouseTransferId = `${company.prefix}-transfer-out-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("warehouseTransfer")
      .values({
        id: warehouseTransferId,
        transferId: `WT-OUT-${key}`,
        fromLocationId: company.locationId,
        toLocationId: company.otherLocationId,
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
        toLocationId: company.otherLocationId,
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
  );
  return shipment.id;
}

/** A Draft shipment of two parts back to the customer, on a return received and dispositioned Return to Customer. */
async function draftSalesReturnShipment(company: Company, key: string) {
  const salesReturnOrderId = `${company.prefix}-rma-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("salesReturnOrder")
      .values({
        id: salesReturnOrderId,
        salesReturnOrderId: `RMA-${key}`,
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
  unwrap(await receiptPosting("post", receipt.id)(handlesOf(company.ctx)));
  await company.db
    .updateTable("salesReturnOrderLine")
    .set({ disposition: "Return to Customer" })
    .where("salesReturnOrderId", "=", salesReturnOrderId)
    .where("companyId", "=", company.companyId)
    .execute();
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromSalesReturnOrder",
      salesReturnOrderId,
      locationId: company.locationId
    })
  );
  return shipment.id;
}

/** A Draft shipment of two parts back to the supplier on a purchase return order. */
async function draftPurchaseReturnShipment(company: Company, key: string) {
  const purchaseReturnOrderId = `${company.prefix}-pro-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        id: purchaseReturnOrderId,
        purchaseReturnOrderId: `PRO-${key}`,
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
        quantity: 2,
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
  return shipment.id;
}

/** A Draft purchase invoice with one G/L Account line of 60 on supplies. */
async function draftPurchaseInvoice(company: Company, key: string) {
  const invoiceId = `${company.prefix}-purchase-invoice-${key}`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: `PI-${key}`,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "G/L Account",
        accountId: company.account("supplies"),
        quantity: 1,
        supplierUnitPrice: 60,
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

// Each test first runs the operation once on a sibling document: two at once
// must leave exactly what one leaves.
const RECEIPTS = [
  ["purchase order", draftReceiptFromPurchaseOrder],
  ["inbound transfer", draftTransferReceipt]
] as const;

for (const [source, draft] of RECEIPTS) {
  test(`two posts of one ${source} receipt at once post it once`, async ({
    connect,
    company
  }) => {
    await stockPart(company, 30, company.otherLocationId);
    const solo = await draft(company, "solo");
    await claim(company, "receipt", solo);
    unwrap(await receiptPosting("post", solo)(handlesOf(company.ctx)));
    const receiptId = await draft(company, "race");
    await claim(company, "receipt", receiptId);

    const outcomes = await twoAtOnce(
      connect,
      company,
      { table: "receipt", id: receiptId },
      receiptPosting("post", receiptId)
    );

    expect({
      posted: succeeded(outcomes),
      ...(await effectOf(company, "receipt", receiptId))
    }).toEqual({ posted: 1, ...(await effectOf(company, "receipt", solo)) });
  });
}

const SHIPMENTS = [
  ["sales order", draftSalesOrderShipment],
  ["purchase order", draftPurchaseOrderShipment],
  ["outbound transfer", draftTransferShipment],
  ["sales return order", draftSalesReturnShipment],
  ["purchase return order", draftPurchaseReturnShipment]
] as const;

for (const [source, draft] of SHIPMENTS) {
  test(`two posts of one ${source} shipment at once post it once`, async ({
    connect,
    company
  }) => {
    await stockPart(company, 30);
    const solo = await draft(company, "solo");
    await claim(company, "shipment", solo);
    unwrap(await shipmentPosting("post", solo)(handlesOf(company.ctx)));
    const shipmentId = await draft(company, "race");
    await claim(company, "shipment", shipmentId);

    const outcomes = await twoAtOnce(
      connect,
      company,
      { table: "shipment", id: shipmentId },
      shipmentPosting("post", shipmentId)
    );

    expect({
      posted: succeeded(outcomes),
      ...(await effectOf(company, "shipment", shipmentId))
    }).toEqual({ posted: 1, ...(await effectOf(company, "shipment", solo)) });
  });

  test(`two voids of one ${source} shipment at once reverse it once`, async ({
    connect,
    company
  }) => {
    await stockPart(company, 30);
    const solo = await draft(company, "solo");
    unwrap(await shipmentPosting("post", solo)(handlesOf(company.ctx)));
    unwrap(await shipmentPosting("void", solo)(handlesOf(company.ctx)));
    const shipmentId = await draft(company, "race");
    unwrap(await shipmentPosting("post", shipmentId)(handlesOf(company.ctx)));

    const outcomes = await twoAtOnce(
      connect,
      company,
      { table: "shipment", id: shipmentId },
      shipmentPosting("void", shipmentId)
    );

    expect({
      voided: succeeded(outcomes),
      ...(await effectOf(company, "shipment", shipmentId))
    }).toEqual({ voided: 1, ...(await effectOf(company, "shipment", solo)) });
  });
}

test("two posts of one purchase invoice at once post it once", async ({
  connect,
  company
}) => {
  const invoiceId = await draftPurchaseInvoice(company, "race");
  await claim(company, "purchaseInvoice", invoiceId);

  const outcomes = await twoAtOnce(
    connect,
    company,
    { table: "purchaseInvoice", id: invoiceId },
    (handles) =>
      invokePosting(
        handles,
        "post-purchase-invoice",
        { type: "post", invoiceId },
        postPurchaseInvoice
      )
  );

  expect({
    posted: succeeded(outcomes),
    ...(await effectOf(company, "purchaseInvoice", invoiceId))
  }).toEqual({ posted: 1, status: "Open", stock: 0, journalLines: 2 });
});

test("a post of a purchase invoice another post has claimed is refused and leaves it to that post", async ({
  client,
  company
}) => {
  const invoiceId = await draftPurchaseInvoice(company, "claimed");
  await claim(company, "purchaseInvoice", invoiceId);

  const result = await postPurchaseInvoiceOperation(operationContext(company), {
    invoiceId
  });

  expect({
    refused: result.error?.category,
    ...(await effectOf(company, "purchaseInvoice", invoiceId))
  }).toEqual({
    refused: "conflict",
    status: "Pending",
    stock: 0,
    journalLines: 0
  });
});

test("a purchase invoice whose operation fails after the post has committed stays posted", async ({
  client,
  company
}) => {
  const invoiceId = await draftPurchaseInvoice(company, "late-failure");

  const result = await postPurchaseInvoiceOperation(
    operationContext(company, { failAfterPost: true }),
    { invoiceId }
  );

  expect({
    failed: Boolean(result.error),
    ...(await effectOf(company, "purchaseInvoice", invoiceId))
  }).toEqual({
    failed: true,
    status: "Open",
    stock: 0,
    journalLines: 2
  });
});

// A purchase order shipment sends parts out for outside processing and books
// no stock movement, so its void has none to reverse.
test("voiding a purchase order shipment moves no stock, as its post moved none", async ({
  company,
  db
}) => {
  await stockPart(company, 30);
  const shipmentId = await draftPurchaseOrderShipment(company, "void-stock");
  unwrap(await shipmentPosting("post", shipmentId)(handlesOf(company.ctx)));
  const afterPost = await effectOf(company, "shipment", shipmentId);

  unwrap(await shipmentPosting("void", shipmentId)(handlesOf(company.ctx)));

  const line = await db
    .selectFrom("purchaseOrderLine")
    .innerJoin("shipmentLine", "shipmentLine.lineId", "purchaseOrderLine.id")
    .select("purchaseOrderLine.quantityShipped")
    .where("shipmentLine.shipmentId", "=", shipmentId)
    .where("purchaseOrderLine.companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect({
    afterPost,
    afterVoid: await effectOf(company, "shipment", shipmentId),
    quantityShipped: Number(line.quantityShipped)
  }).toEqual({
    afterPost: { status: "Posted", stock: 0, journalLines: 0 },
    afterVoid: { status: "Voided", stock: 0, journalLines: 0 },
    quantityShipped: 0
  });
});

/** The document's journal lines summed per account, leaving out the accounts that net to zero. */
async function unbalancedAccounts(company: Company, documentId: string) {
  const rows = await company.db
    .selectFrom("journalLine")
    .select(["accountId", (eb) => eb.fn.sum<string>("amount").as("net")])
    .where("documentId", "=", documentId)
    .where("companyId", "=", company.companyId)
    .groupBy("accountId")
    .execute();
  return rows.filter((row) => Math.abs(Number(row.net)) > 0.000001);
}

const purchaseInvoicePosting =
  (type: "post" | "void", invoiceId: string) =>
  (handles: ReturnType<typeof handlesOf>) =>
    invokePosting(
      handles,
      "post-purchase-invoice",
      { type, invoiceId },
      postPurchaseInvoice
    );

/**
 * Draft receipts of one unit each on one purchase order line: copies of the
 * receipt the purchase order makes. Only a purchase order or sales return
 * receipt can be voided.
 */
async function purchaseOrderReceipts(company: Company) {
  const template = await draftReceiptFromPurchaseOrder(company, "copied");
  await company.db
    .updateTable("receiptLine")
    .set({ receivedQuantity: 1 })
    .where("receiptId", "=", template)
    .where("companyId", "=", company.companyId)
    .execute();
  // Room on the line for every round CI may run.
  await company.db
    .updateTable("purchaseOrderLine")
    .set({ purchaseQuantity: 10_000 })
    .where("purchaseOrderId", "=", `${company.prefix}-po-copied`)
    .where("companyId", "=", company.companyId)
    .execute();
  return (_: Company, key: string) => copyDraftReceipt(company, template, key);
}

const POST_AND_VOID_ROUNDS = raceRounds(6);

const POST_AND_VOID = [
  {
    document: "receipt",
    label: "purchase order receipt",
    drafts: purchaseOrderReceipts,
    posting: receiptPosting
  },
  {
    document: "shipment",
    label: "sales order shipment",
    drafts: async () => draftSalesOrderShipment,
    posting: shipmentPosting
  },
  {
    document: "purchaseInvoice",
    label: "purchase invoice",
    drafts: async () => draftPurchaseInvoice,
    posting: purchaseInvoicePosting
  }
] as const;

for (const { document, label, drafts, posting } of POST_AND_VOID) {
  test(
    `two posts and a void of one ${label} at once post it once, and a void that follows reverses it to zero`,
    { timeout: raceTimeout(POST_AND_VOID_ROUNDS, 1_000) },
    async ({ company }) => {
      await stockPart(company, 100);
      const draft = await drafts(company);
      const solo = await draft(company, "solo");
      await claim(company, document, solo);
      unwrap(await posting("post", solo)(handlesOf(company.ctx)));
      const once = await effectOf(company, document, solo);
      const on = (db: Kysely<KyselyDatabase>) =>
        handlesOf({ ...company.ctx, db });

      await race({
        rounds: POST_AND_VOID_ROUNDS,
        // A post takes tens of milliseconds: the spread starts the void
        // after it has committed in some rounds, before it in others.
        maxDelayMs: 200,
        setup: async (round) => {
          const id = await draft(company, `race-${round}`);
          await claim(company, document, id);
          return id;
        },
        operations: {
          firstPost: (db, id) => posting("post", id)(on(db)),
          secondPost: (db, id) => posting("post", id)(on(db)),
          void: (db, id) => posting("void", id)(on(db))
        },
        invariant: async (id, outcomes) => {
          const voided = outcomes.void.ok;
          expect({
            deadlocked: deadlocked(outcomes),
            posted: [outcomes.firstPost, outcomes.secondPost].filter(
              (outcome) => outcome.ok
            ).length,
            ...(await effectOf(company, document, id)),
            unbalancedAccounts: voided
              ? await unbalancedAccounts(company, id)
              : []
          }).toEqual({
            deadlocked: [],
            posted: 1,
            ...(voided
              ? {
                  status: "Voided",
                  stock: 0,
                  journalLines: 2 * once.journalLines
                }
              : once),
            unbalancedAccounts: []
          });
        }
      });
    }
  );
}
