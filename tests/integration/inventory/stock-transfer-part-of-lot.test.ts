// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Moving part of a lot splits it: the lot stays where it is with what is left,
// and a new lot, split from it, goes to the other bin. Unpicking one line undoes
// that line's split and no other.

import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { lotsOf, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import { createBin } from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import {
  pickStockTransferLineEntity,
  unpickStockTransferLine
} from "~/modules/inventory/inventory.server";

/** A released transfer of a batch part from the shelf: 2 to one bin and 3 to
 *  another. The shelf holds one lot of 8. */
async function transferOfLot(company: Company) {
  const shelf = await createBin(company, "shelf");
  const binA = await createBin(company, "bin-a");
  const binB = await createBin(company, "bin-b");
  const transferId = `${company.prefix}-transfer`;
  const lines = [
    { id: `${transferId}-1`, quantity: 2, toStorageUnitId: binA },
    { id: `${transferId}-2`, quantity: 3, toStorageUnitId: binB }
  ] as const;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", company.partId)
      .execute();
    await trx
      .insertInto("stockTransfer")
      .values({
        id: transferId,
        stockTransferId: "ST-1",
        locationId: company.locationId,
        status: "Released",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("stockTransferLine")
      .values(
        lines.map((line) => ({
          ...line,
          stockTransferId: transferId,
          itemId: company.partId,
          fromStorageUnitId: shelf,
          requiresBatchTracking: true,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const lotId = `${company.prefix}-lot`;
  await seedLot(company.db, {
    id: lotId,
    readableId: "LOT-1",
    itemId: company.partId,
    companyId: company.companyId,
    createdBy: USER,
    stock: [
      { locationId: company.locationId, storageUnitId: shelf, quantity: 8 }
    ]
  });
  return { shelf, binA, binB, lotId, lineA: lines[0].id, lineB: lines[1].id };
}

const lots = (company: Company) =>
  lotsOf(company.db, company.companyId, company.partId);

const splits = (company: Company) =>
  trackedActivities(company.db, company.companyId, ["Split"]);

async function lineOf(company: Company, lineId: string) {
  const line = await company.db
    .selectFrom("stockTransferLine")
    .select(["trackedEntityId", "pickedQuantity"])
    .where("id", "=", lineId)
    .executeTakeFirstOrThrow();
  return { lot: line.trackedEntityId, picked: Number(line.pickedQuantity) };
}

test("a pick of part of a lot sends a new lot, split from it, to the other bin", async ({
  as,
  company
}) => {
  const transfer = await transferOfLot(company);

  unwrap(
    await pickStockTransferLineEntity(as.system(), {
      lineId: transfer.lineA,
      trackedEntityId: transfer.lotId,
      quantity: 2,
      locationId: company.locationId
    })
  );

  const [, moved] = await lots(company);
  expect(await lots(company)).toEqual([
    {
      id: transfer.lotId,
      quantity: 6,
      status: "Available",
      splitFrom: null,
      stock: { [transfer.shelf]: 6 }
    },
    {
      id: moved!.id,
      quantity: 2,
      status: "Available",
      splitFrom: transfer.lotId,
      stock: { [transfer.binA]: 2 }
    }
  ]);
  expect(await splits(company)).toEqual([
    {
      type: "Split",
      inputs: { [transfer.lotId]: 2 },
      outputs: { [moved!.id]: 2 }
    }
  ]);
  expect(await lineOf(company, transfer.lineA)).toEqual({
    lot: moved!.id,
    picked: 2
  });
});

test("an unpick of one line puts its lot back and leaves the other line's lot where it went", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const transfer = await transferOfLot(company);
  for (const [lineId, quantity] of [
    [transfer.lineA, 2],
    [transfer.lineB, 3]
  ] as const) {
    unwrap(
      await pickStockTransferLineEntity(ctx, {
        lineId,
        trackedEntityId: transfer.lotId,
        quantity,
        locationId: company.locationId
      })
    );
  }
  const [, lotA, lotB] = await lots(company);

  unwrap(
    await unpickStockTransferLine(ctx, {
      lineId: transfer.lineA,
      trackedEntityId: lotA!.id,
      locationId: company.locationId
    })
  );

  // 8 - 3 still at bin B = 5 on the shelf.
  expect(await lots(company)).toEqual([
    {
      id: transfer.lotId,
      quantity: 5,
      status: "Available",
      splitFrom: null,
      stock: { [transfer.shelf]: 5 }
    },
    {
      id: lotA!.id,
      quantity: 0,
      status: "Consumed",
      splitFrom: transfer.lotId,
      stock: {}
    },
    {
      id: lotB!.id,
      quantity: 3,
      status: "Available",
      splitFrom: transfer.lotId,
      stock: { [transfer.binB]: 3 }
    }
  ]);
  expect(await splits(company)).toEqual([
    {
      type: "Split",
      inputs: { [transfer.lotId]: 3 },
      outputs: { [lotB!.id]: 3 }
    }
  ]);
  expect((await lineOf(company, transfer.lineA)).picked).toBe(0);
  expect(await lineOf(company, transfer.lineB)).toEqual({
    lot: lotB!.id,
    picked: 3
  });
});

test("an unpicked lot can be picked again", async ({ as, company }) => {
  const ctx = as.system();
  const transfer = await transferOfLot(company);
  const pick = () =>
    pickStockTransferLineEntity(ctx, {
      lineId: transfer.lineA,
      trackedEntityId: transfer.lotId,
      quantity: 2,
      locationId: company.locationId
    });
  unwrap(await pick());
  const [, first] = await lots(company);
  unwrap(
    await unpickStockTransferLine(ctx, {
      lineId: transfer.lineA,
      trackedEntityId: first!.id,
      locationId: company.locationId
    })
  );

  unwrap(await pick());

  const [shelf, , second] = await lots(company);
  expect([shelf!.stock, second!.stock]).toEqual([
    { [transfer.shelf]: 6 },
    { [transfer.binA]: 2 }
  ]);
});
