// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Two documents posting against one order line at once, against the live
// database. Each post reads the line before its transaction; a third
// connection holds the line's row lock so both posts have read it before
// either writes. The line's counter must still count both documents.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import { postReceipt } from "~/modules/inventory/inventory.service";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import { type Company, seed, USER } from "../../helpers/company";
import { type Connect } from "../../helpers/database";
import {
  draftReceiptFromPurchaseOrder,
  shipSalesOrder,
  stockPart
} from "../../helpers/documents";
import { handlesOf } from "../../helpers/handles";
import { createReturnsCompany } from "../../helpers/service-return";
import { expect, test } from "../../helpers/test";

async function backendPid(db: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(db);
  return rows[0]!.pid;
}

/** Waits until every one of `pids` waits on a lock held by `holders`, or
 *  by anyone when `holders` is empty. */
async function waitUntilWaiting(
  db: Kysely<KyselyDatabase>,
  pids: number[],
  holders: number[] = []
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ waiting: number }>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE pid = ANY(${pids}::int[])
        AND (
          cardinality(${holders}::int[]) = 0
            AND cardinality(pg_blocking_pids(pid)) > 0
          OR pg_blocking_pids(pid) && ${holders}::int[]
        )
    `.execute(db);
    if (rows[0]?.waiting === pids.length) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected the connections to wait for the held lock");
}

type Result = { error: unknown };

/** A refusal's message, or a database failure's SQLSTATE (40P01 is a
 *  deadlock); null when the call succeeded. */
function failure(result: Result): string | null {
  const error = result.error as {
    message?: string;
    code?: string;
    cause?: { code?: string };
  } | null;
  if (!error) return null;
  return error.message || error.code || error.cause?.code || "failed";
}

/**
 * Holds `lineId`'s row lock in `table` on a third connection, starts each
 * post on its own connection, waits until both wait on a lock, then lets go.
 */
async function raceOnLine(
  connect: Connect,
  company: Company,
  table: "salesOrderLine" | "purchaseOrderLine",
  lineId: string,
  posts: ((db: Kysely<KyselyDatabase>) => Promise<Result>)[]
): Promise<Result[]> {
  const holder = await connect();
  const monitor = await connect();
  const connections = [company.db];
  for (let i = 1; i < posts.length; i++) {
    connections.push(await connect());
  }
  let release!: () => void;
  const released = new Promise<void>((done) => {
    release = done;
  });
  let held!: () => void;
  const holding = new Promise<void>((done) => {
    held = done;
  });
  const holdingLock = holder.transaction().execute(async (trx) => {
    await sql`SELECT 1 FROM ${sql.table(table)} WHERE id = ${lineId} FOR NO KEY UPDATE`.execute(
      trx
    );
    held();
    await released;
  });
  void holdingLock.catch(() => {});
  try {
    await Promise.race([holding, holdingLock]);
    const pids = await Promise.all(connections.map(backendPid));
    const running = posts.map((post, i) => post(connections[i]!));
    for (const run of running) void run.catch(() => {});
    await waitUntilWaiting(monitor, pids);
    release();
    await holdingLock;
    return await Promise.all(running);
  } finally {
    release();
    await holdingLock.catch(() => {});
  }
}

/** Two Draft invoices of 2 each against the shipped order line of 4. */
async function twoInvoicesOnOneOrderLine(company: Company) {
  await stockPart(company, 10);
  await shipSalesOrder(company, "race");
  const line = await company.db
    .selectFrom("salesOrderLine")
    .select("id")
    .where("salesOrderId", "=", `${company.prefix}-so-race`)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const invoiceIds = [
    `${company.prefix}-invoice-a`,
    `${company.prefix}-invoice-b`
  ];
  await seed(company, async (trx) => {
    for (const [index, invoiceId] of invoiceIds.entries()) {
      await trx
        .insertInto("salesInvoice")
        .values({
          id: invoiceId,
          invoiceId: `INV-${index + 1}`,
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Draft",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesInvoiceShipment")
        .values({
          id: invoiceId,
          shippingCost: 0,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesInvoiceLine")
        .values({
          invoiceId,
          invoiceLineType: "Part",
          itemId: company.partId,
          salesOrderLineId: line.id,
          quantity: 2,
          unitPrice: 25,
          exchangeRate: 1,
          unitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  return { lineId: line.id, invoiceIds };
}

/** Two Draft receipts of 4 each against the purchase order line of 10. */
async function twoReceiptsOfOneOrderLine(company: Company) {
  const first = await draftReceiptFromPurchaseOrder(company, "race");
  const second = `${company.prefix}-receipt-b`;
  await company.db
    .updateTable("receiptLine")
    .set({ receivedQuantity: 4 })
    .where("receiptId", "=", first)
    .where("companyId", "=", company.companyId)
    .execute();
  // A copy of the first receipt, as a second Draft receipt of the same line.
  await sql`
    INSERT INTO "receipt"
    SELECT (jsonb_populate_record(r, jsonb_build_object('id', ${second}::text, 'receiptId', r."receiptId" || '-B'))).*
    FROM "receipt" r WHERE r.id = ${first}
  `.execute(company.db);
  await sql`
    INSERT INTO "receiptLine"
    SELECT (jsonb_populate_record(l, jsonb_build_object('id', l.id || '-b', 'receiptId', ${second}::text))).*
    FROM "receiptLine" l WHERE l."receiptId" = ${first}
  `.execute(company.db);
  const line = await company.db
    .selectFrom("purchaseOrderLine")
    .select("id")
    .where("purchaseOrderId", "=", `${company.prefix}-po-race`)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return { lineId: line.id, receiptIds: [first, second] };
}

test("two sales invoices posted at once on one order line both count in quantityInvoiced", async ({
  connect,
  company
}) => {
  const { lineId, invoiceIds } = await twoInvoicesOnOneOrderLine(company);
  await raceOnLine(
    connect,
    company,
    "salesOrderLine",
    lineId,
    invoiceIds.map(
      (invoiceId) => (db) =>
        invokePosting(
          handlesOf({ db, companyId: company.companyId, userId: USER }),
          "post-sales-invoice",
          { type: "post", invoiceId },
          postSalesInvoice
        )
    )
  );

  const [line, posted] = await Promise.all([
    company.db
      .selectFrom("salesOrderLine")
      .select(["quantityInvoiced", "invoicedComplete", "saleQuantity"])
      .where("id", "=", lineId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("salesInvoiceLine")
      .innerJoin(
        "salesInvoice",
        "salesInvoice.id",
        "salesInvoiceLine.invoiceId"
      )
      .select((eb) =>
        eb.fn.sum<string>("salesInvoiceLine.quantity").as("quantity")
      )
      .where("salesInvoiceLine.salesOrderLineId", "=", lineId)
      .where("salesInvoice.status", "not in", ["Draft", "Pending", "Voided"])
      .executeTakeFirstOrThrow()
  ]);
  const invoiced = Number(posted.quantity ?? 0);
  expect(invoiced).toBeGreaterThan(0);
  expect({
    quantityInvoiced: Number(line.quantityInvoiced),
    invoicedComplete: line.invoicedComplete
  }).toEqual({
    quantityInvoiced: invoiced,
    invoicedComplete: invoiced >= Number(line.saleQuantity)
  });
});

test("two receipts posted at once on one purchase order line both count in quantityReceived", async ({
  connect,
  company
}) => {
  const { lineId, receiptIds } = await twoReceiptsOfOneOrderLine(company);
  await raceOnLine(
    connect,
    company,
    "purchaseOrderLine",
    lineId,
    receiptIds.map(
      (receiptId) => (db) =>
        invokePosting(
          handlesOf({ db, companyId: company.companyId, userId: USER }),
          "post-receipt",
          { type: "post", receiptId },
          postReceipt
        )
    )
  );

  const [line, posted] = await Promise.all([
    company.db
      .selectFrom("purchaseOrderLine")
      .select(["quantityReceived", "receivedComplete", "purchaseQuantity"])
      .where("id", "=", lineId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("receiptLine")
      .innerJoin("receipt", "receipt.id", "receiptLine.receiptId")
      .select((eb) =>
        eb.fn.sum<string>("receiptLine.receivedQuantity").as("quantity")
      )
      .where("receiptLine.lineId", "=", lineId)
      .where("receipt.status", "=", "Posted")
      .executeTakeFirstOrThrow()
  ]);
  const received = Number(posted.quantity ?? 0);
  expect(received).toBeGreaterThan(0);
  expect({
    quantityReceived: Number(line.quantityReceived),
    receivedComplete: line.receivedComplete
  }).toEqual({
    quantityReceived: received,
    receivedComplete: received >= Number(line.purchaseQuantity)
  });
});

// A void writes the return line, then locks the return order to set its
// status; a post locks the order, then writes the line. Neither may wait on
// the other. The post's receipt also returns a second item; a third
// connection holds that item's row, so the post stops on its cost layer's
// foreign key check, between its order lock and its line write, while the
// void runs.
test("a return receipt void and a post of another receipt on the same return line do not deadlock", async ({
  connect,
  db
}) => {
  const returns = await createReturnsCompany(db);
  const voider = await connect();
  const holder = await connect();
  const monitor = await connect();
  let release!: () => void;
  const released = new Promise<void>((done) => {
    release = done;
  });
  let holdingLock: Promise<void> | undefined;
  try {
    const { rmaId, lineIds } = await returns.addRma([
      { itemId: returns.unitItemId, returnType: "Return to Stock" },
      { itemId: returns.stockItemId, returnType: "Return to Stock" }
    ]);
    const [shared, postOnly] = lineIds as [string, string];
    await returns.db
      .updateTable("salesReturnOrderLine")
      .set({ quantity: 2 })
      .where("id", "=", shared)
      .execute();
    const handles = handlesOf(returns.ctx);
    /** A Draft receipt of one unit of each line in `received`. */
    const receiptOf = async (received: string[]) => {
      const created = await invokeCreate(handles, {
        type: "receiptFromSalesReturnOrder",
        salesReturnOrderId: rmaId,
        locationId: returns.locationId
      });
      if (created.error) throw created.error;
      for (const lineId of [shared, postOnly]) {
        await returns.db
          .updateTable("receiptLine")
          .set({ receivedQuantity: received.includes(lineId) ? 1 : 0 })
          .where("receiptId", "=", created.data.id)
          .where("lineId", "=", lineId)
          .execute();
      }
      return created.data.id;
    };
    const posted = await receiptOf([shared]);
    expect((await returns.postReceipt("post", posted)).error).toBeNull();
    const draft = await receiptOf([shared, postOnly]);
    const [holderPid, postPid, voidPid] = await Promise.all([
      backendPid(holder),
      backendPid(returns.db),
      backendPid(voider)
    ]);

    let held!: () => void;
    const holding = new Promise<void>((done) => {
      held = done;
    });
    holdingLock = holder.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM "item" WHERE id = ${returns.stockItemId} FOR UPDATE`.execute(
        trx
      );
      held();
      await released;
    });
    void holdingLock.catch(() => {});
    await Promise.race([holding, holdingLock]);
    const posting = invokePosting(
      handles,
      "post-receipt",
      { type: "post", receiptId: draft },
      postReceipt
    );
    void posting.catch(() => {});
    await waitUntilWaiting(monitor, [postPid], [holderPid]);

    const voiding = invokePosting(
      handlesOf({
        db: voider,
        companyId: returns.companyId,
        userId: returns.ctx.userId
      }),
      "post-receipt",
      { type: "void", receiptId: posted },
      postReceipt
    );
    void voiding.catch(() => {});
    await waitUntilWaiting(monitor, [voidPid], [postPid]);

    release();
    await holdingLock;
    const [post, voided] = await Promise.all([posting, voiding]);

    expect({ post: failure(post), void: failure(voided) }).toEqual({
      post: null,
      void: null
    });
    expect(await returns.returnLines(rmaId)).toEqual([
      { id: shared, quantityReceived: 1, quantityShipped: 0 },
      { id: postOnly, quantityReceived: 1, quantityShipped: 0 }
    ]);
  } finally {
    release();
    await holdingLock?.catch(() => {});
  }
});
