// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The serial and batch stock a stock transfer can pick at a location: only
// Available units count, a batch item's stock is split by batch, and stock
// with no serial or batch number is listed apart, since it cannot be picked.

import { seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { getTrackedStockAtLocation } from "~/modules/inventory/inventory.server";

test("lists Available units by item, bin and batch, and unnumbered stock apart", async ({
  as,
  company
}) => {
  const { prefix, companyId, locationId } = company;
  const bin = `${prefix}-bin`;
  const serialItem = `${prefix}-serial`;
  const batchItem = `${prefix}-batch`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({ id: bin, name: "A1", locationId, companyId, createdBy: USER })
      .execute();
    const part = (id: string) => ({
      id,
      readableId: id,
      name: id,
      type: "Part" as const,
      replenishmentSystem: "Buy" as const,
      companyId,
      createdBy: USER
    });
    await trx
      .insertInto("item")
      .values([
        { ...part(serialItem), itemTrackingType: "Serial" },
        { ...part(batchItem), itemTrackingType: "Batch" }
      ])
      .execute();
    const units = [
      { key: "sn-1", itemId: serialItem, quantity: 1, status: "Available" },
      { key: "sn-2", itemId: serialItem, quantity: 1, status: "Available" },
      { key: "sn-3", itemId: serialItem, quantity: 1, status: "On Hold" },
      { key: "b-1", itemId: batchItem, quantity: 3, status: "Available" },
      { key: "b-2", itemId: batchItem, quantity: 2, status: "Available" }
    ] as const;
    await trx
      .insertInto("trackedEntity")
      .values(
        units.map((unit) => ({
          id: `${prefix}-${unit.key}`,
          readableId: unit.key.toUpperCase(),
          itemId: unit.itemId,
          quantity: unit.quantity,
          status: unit.status,
          sourceDocument: "Item" as const,
          sourceDocumentId: unit.itemId,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([
        ...units.map((unit) => ({
          itemId: unit.itemId,
          trackedEntityId: `${prefix}-${unit.key}`,
          quantity: unit.quantity,
          locationId,
          storageUnitId: bin,
          entryType: "Positive Adjmt." as const,
          companyId,
          createdBy: USER
        })),
        // Batch stock that was never given a batch number.
        {
          itemId: batchItem,
          trackedEntityId: null,
          quantity: 4,
          locationId,
          storageUnitId: bin,
          entryType: "Positive Adjmt." as const,
          companyId,
          createdBy: USER
        }
      ])
      .execute();
  });

  const result = await getTrackedStockAtLocation(
    as.employee({ inventory: "all" }),
    { locationId }
  );

  expect(result).toBeOk();
  const { stock, unnumbered } = result.unwrap();
  expect(
    [...stock].sort((a, b) =>
      `${a.itemId}${a.batchNumber}`.localeCompare(`${b.itemId}${b.batchNumber}`)
    )
  ).toEqual([
    {
      itemId: batchItem,
      storageUnitId: bin,
      batchNumber: "B-1",
      expirationDate: null,
      quantity: 3
    },
    {
      itemId: batchItem,
      storageUnitId: bin,
      batchNumber: "B-2",
      expirationDate: null,
      quantity: 2
    },
    {
      itemId: serialItem,
      storageUnitId: bin,
      batchNumber: null,
      expirationDate: null,
      quantity: 2
    }
  ]);
  expect(unnumbered).toEqual([
    { itemId: batchItem, storageUnitId: bin, quantity: 4 }
  ]);
});
