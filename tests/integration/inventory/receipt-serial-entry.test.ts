// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A receipt line of a serial part has one box per received unit. Each box saves
// as it is left; a value that is refused empties its box, so the serial it held
// before cannot post in its place.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  postReceipt,
  setReceiptLineSerial,
  updateReceiptLines
} from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

const serialItemId = (company: Company) => `${company.prefix}-serial`;

async function createSerialPart(company: Company) {
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: serialItemId(company),
        readableId: serialItemId(company),
        name: "Motor",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
}

/** A Draft receipt for `quantity` of the serial part, on a new order. */
async function draftReceipt(company: Company, quantity = 3, key = "1") {
  const purchaseOrderId = `${company.prefix}-po-${key}`;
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
        purchaseOrderId: `PO-${key}`,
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
        itemId: serialItemId(company),
        purchaseQuantity: quantity,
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
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  const line = await company.db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", receipt.id)
    .executeTakeFirstOrThrow();
  return { receiptId: receipt.id, receiptLineId: line.id };
}

type Receipt = Awaited<ReturnType<typeof draftReceipt>>;

/** Saves each serial in the box of its position. */
async function fillBoxes(
  ctx: ServiceContext,
  receipt: Receipt,
  serialNumbers: string[]
) {
  for (const [index, serialNumber] of serialNumbers.entries()) {
    unwrap(
      await setReceiptLineSerial(ctx, { ...receipt, index, serialNumber })
    );
  }
}

/** The line's filled boxes, in order. */
async function boxesOf(company: Company, { receiptLineId }: Receipt) {
  return company.db
    .selectFrom("trackedEntity")
    .select([
      "id",
      "readableId",
      "status",
      sql<number>`(attributes ->> 'Receipt Line Index')::int`.as("index")
    ])
    .where("companyId", "=", company.companyId)
    .where(sql<boolean>`attributes ->> 'Receipt Line' = ${receiptLineId}`)
    .orderBy("index")
    .execute();
}

const serialsOf = async (company: Company, receipt: Receipt) =>
  (await boxesOf(company, receipt)).map((box) => [box.index, box.readableId]);

async function statusAndStock(company: Company, { receiptId }: Receipt) {
  const receipt = await company.db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receiptId)
    .executeTakeFirstOrThrow();
  const ledger = await company.db
    .selectFrom("itemLedger")
    .select("quantity")
    .where("documentId", "=", receiptId)
    .execute();
  return {
    status: receipt.status,
    received: ledger.map((row) => Number(row.quantity))
  };
}

describe("a receipt line's serial boxes", () => {
  test("a saved box holds one unit, which a new value renames and an empty one deletes", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    const save = async (index: number, serialNumber: string) =>
      unwrap(
        await setReceiptLineSerial(ctx, { ...receipt, index, serialNumber })
      );

    await save(0, "SN-1");
    await save(2, "SN-3");
    const [first] = await boxesOf(company, receipt);
    expect(await serialsOf(company, receipt)).toEqual([
      [0, "SN-1"],
      [2, "SN-3"]
    ]);

    await save(0, "SN-1B");
    const [renamed] = await boxesOf(company, receipt);
    expect(renamed).toEqual({ ...first, readableId: "SN-1B" });

    await save(0, "");
    expect(await serialsOf(company, receipt)).toEqual([[2, "SN-3"]]);
  });

  test("a serial already in another box is refused, and its box is emptied", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-1", "SN-2"]);

    const settled = await setReceiptLineSerial(ctx, {
      ...receipt,
      index: 1,
      serialNumber: "SN-1"
    });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("conflict");
    expect(await serialsOf(company, receipt)).toEqual([[0, "SN-1"]]);
  });

  test("the serial of a unit already received is refused, and its box is emptied", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const earlier = await draftReceipt(company, 1, "earlier");
    await fillBoxes(ctx, earlier, ["SN-1"]);
    unwrap(await postReceipt(ctx, { receiptId: earlier.receiptId }));

    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-2"]);
    const settled = await setReceiptLineSerial(ctx, {
      ...receipt,
      index: 0,
      serialNumber: "SN-1"
    });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("conflict");
    expect(await serialsOf(company, receipt)).toEqual([]);
    expect(await boxesOf(company, earlier)).toEqual([
      expect.objectContaining({ readableId: "SN-1", status: "Available" })
    ]);
  });
});

describe("posting a receipt of serial units", () => {
  test("a receipt with an empty box is refused and stays a draft", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1"]);

    const settled = await postReceipt(ctx, { receiptId: receipt.receiptId });
    const error = settled.isErr() ? settled.error : null;

    expect(error?.category).toBe("rule");
    expect(await statusAndStock(company, receipt)).toEqual({
      status: "Draft",
      received: []
    });
    expect((await boxesOf(company, receipt)).map((box) => box.status)).toEqual([
      "On Hold",
      "On Hold"
    ]);
  });

  test("with every box filled, each unit is received and Available", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1", "SN-2"]);

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

    expect(await statusAndStock(company, receipt)).toEqual({
      status: "Posted",
      received: [1, 1, 1]
    });
    expect(
      (await boxesOf(company, receipt)).map((box) => [
        box.readableId,
        box.status
      ])
    ).toEqual([
      ["SN-0", "Available"],
      ["SN-1", "Available"],
      ["SN-2", "Available"]
    ]);
  });

  test("a serial entered before the received quantity was lowered is not received", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    await createSerialPart(company);
    const receipt = await draftReceipt(company);
    await fillBoxes(ctx, receipt, ["SN-0", "SN-1", "SN-2"]);
    unwrap(
      await updateReceiptLines(ctx, {
        ids: [receipt.receiptLineId],
        field: "receivedQuantity",
        value: "2"
      })
    );

    unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

    const units = await company.db
      .selectFrom("trackedEntity")
      .select(["readableId", "status"])
      .where("itemId", "=", serialItemId(company))
      .orderBy("readableId")
      .execute();
    expect(units).toEqual([
      { readableId: "SN-0", status: "Available" },
      { readableId: "SN-1", status: "Available" }
    ]);
  });
});
