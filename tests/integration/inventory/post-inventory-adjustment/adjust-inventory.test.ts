// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The adjustment operation takes what the quantities page sends, and an API or
// MCP caller reaches the operation, not the page. Runs against the local stack
// (SUPABASE_DB_URL and its PostgREST); skipped without one.

import {
  createCompany,
  type Company,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import {
  createProjectCompany,
  PROJECT_TEST_USER
} from "@tests/helpers/project";
import { raceBehindRowLock } from "@tests/helpers/row-lock-race";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { adjustInventory } from "~/modules/inventory/inventory.server";
import { postInventoryAdjustment } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

// The page always names a serial or lot for a Serial or Batch item, a new id
// for new stock; a caller that sends only the number must not book stock with
// no lot on a tracked item.
test("an increase of a batch item with only a batch number starts a lot with that number", async ({
  client,
  company,
  db
}) => {
  const itemId = `${company.prefix}-batch`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: itemId,
        name: "Batch part",
        type: "Part",
        itemTrackingType: "Batch",
        replenishmentSystem: "Buy",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 10 })
      .where("itemId", "=", itemId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

  const result = await adjustInventory(
    operationContext(company, client, USER),
    {
      itemId,
      adjustmentType: "Positive Adjmt.",
      quantity: 5,
      locationId: company.locationId,
      readableId: "B-100"
    }
  );
  expect(result).toBeOk();

  const rows = await db
    .selectFrom("itemLedger as il")
    .leftJoin("trackedEntity as te", "te.id", "il.trackedEntityId")
    .select(["il.quantity", "te.readableId", "te.status", "te.quantity as lot"])
    .where("il.itemId", "=", itemId)
    .where("il.companyId", "=", company.companyId)
    .execute();
  expect(
    rows.map((row) => ({
      quantity: Number(row.quantity),
      readableId: row.readableId,
      status: row.status,
      lot: Number(row.lot)
    }))
  ).toEqual([
    { quantity: 5, readableId: "B-100", status: "Available", lot: 5 }
  ]);
});

// The page sends the row's stock owner; an operation input without the field
// dropped it, and the adjustment landed on common stock.
test("an adjustment sets the stock of the owner it names", async ({
  client,
  db
}) => {
  const project = await createProjectCompany(db);
  await project.enableProjectStock();
  // 10 in common stock, 4 in the project's stock.
  const { itemId, locationId } = await project.addStockedItem("owned", {
    quantity: 10,
    unitCost: 10
  });
  await project.addStripeStock({
    itemId,
    locationId,
    projectId: project.projectId,
    quantity: 4,
    unitCost: 12
  });

  const result = await adjustInventory(
    operationContext(project, client, PROJECT_TEST_USER),
    {
      itemId,
      adjustmentType: "Set Quantity",
      quantity: 3,
      locationId,
      projectId: project.projectId
    }
  );
  expect(result).toBeOk();

  const stock = await project.db
    .selectFrom("itemStockQuantities")
    .select(["projectId", "quantityOnHand"])
    .where("itemId", "=", itemId)
    .where("companyId", "=", project.companyId)
    .orderBy("projectId")
    .execute();
  expect(
    stock.map((row) => [row.projectId, Number(row.quantityOnHand)])
  ).toEqual([
    ["", 10],
    [project.projectId, 3]
  ]);
});

// The posting reads the item, so the MES, which posts to it directly, and the
// operation are held to one rule: the stock of a Serial or Batch item is a
// serial or lot, and a serial or lot belongs to such an item.
describe("an adjustment read against its item", () => {
  let f: Company;
  let binA: string;
  let binB: string;
  let scrapReasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    binA = `${f.prefix}-bin-a`;
    binB = `${f.prefix}-bin-b`;
    scrapReasonId = `${f.prefix}-damaged`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("storageUnit")
        .values(
          [binA, binB].map((id) => ({
            id,
            name: id,
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("scrapReason")
        .values({
          id: scrapReasonId,
          name: "Damaged",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
  });

  const adjust = (
    input: Parameters<typeof postInventoryAdjustment>[1],
    db: Company["db"] = f.db
  ) =>
    invokePosting(
      handlesOf({ db, companyId: f.companyId, userId: USER }),
      "post-inventory-adjustment",
      input,
      postInventoryAdjustment
    );

  async function item(
    key: string,
    itemTrackingType: "Inventory" | "Batch" | "Serial"
  ) {
    const id = `${f.prefix}-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id,
          readableId: id,
          name: key,
          type: "Part",
          itemTrackingType,
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: "FIFO", unitCost: 10 })
        .where("itemId", "=", id)
        .where("companyId", "=", f.companyId)
        .execute();
    });
    return id;
  }

  /** A lot of `itemId` with `quantity` on hand in `storageUnitId` at `locationId`. */
  async function lot(
    itemId: string,
    {
      locationId,
      storageUnitId
    }: { locationId: string; storageUnitId: string | null },
    quantity: number
  ) {
    const id = `${itemId}-lot`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id,
          readableId: "LOT-1",
          quantity,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: itemId,
          itemId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId,
          trackedEntityId: id,
          quantity,
          locationId,
          storageUnitId,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    return id;
  }

  /** The item's ledger rows as `[lot, quantity]`. */
  async function ledger(itemId: string) {
    const rows = await f.db
      .selectFrom("itemLedger")
      .select(["trackedEntityId", "quantity"])
      .where("itemId", "=", itemId)
      .where("companyId", "=", f.companyId)
      .orderBy("createdAt")
      .execute();
    return rows.map((row) => [row.trackedEntityId, Number(row.quantity)]);
  }

  test("refuses a serial or lot on an item that is not Serial or Batch", async () => {
    const itemId = await item("untracked", "Inventory");

    const result = await adjust({
      adjustmentType: "Positive Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: `${itemId}-minted`,
      quantity: 5
    });

    expect(result.error?.message).toBe(
      "Only a Serial or Batch item has serials or lots: leave out trackedEntityId"
    );
    expect(await ledger(itemId)).toEqual([]);
  });

  test("refuses a lot that has no stock of the item at the location", async () => {
    const itemId = await item("elsewhere", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.otherLocationId, storageUnitId: null },
      4
    );

    const result = await adjust({
      adjustmentType: "Negative Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: id,
      quantity: 1
    });

    expect(result.error?.message).toBe(
      "The tracked entity has no stock of this item at this location"
    );
    expect(await ledger(itemId)).toEqual([[id, 4]]);
  });

  test("refuses more than one unit of a serial item", async () => {
    const itemId = await item("serial", "Serial");

    const result = await adjust({
      adjustmentType: "Positive Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      readableId: "SN-1",
      quantity: 2
    });

    expect(result.error?.message).toBe(
      "Serial items can only have a quantity of 1"
    );
    expect(await ledger(itemId)).toEqual([]);
  });

  // The quantities page's Untracked row of a batch item holds stock from
  // before the item was tracked; its scrap names no lot. Given a new id, it
  // failed on "Tracked entity not found" for an id the caller never sent.
  test("takes a scrap of a batch item that names no lot from stock with no lot only", async () => {
    const itemId = await item("scrap", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      6
    );
    const scrap = (quantity: number) =>
      adjust({
        adjustmentType: "Scrap",
        itemId,
        locationId: f.locationId,
        storageUnitId: binA,
        scrapReasonId,
        quantity
      });

    expect((await scrap(1)).error?.message).toBe(
      "Insufficient quantity for scrap"
    );
    await seedBatch(f, (trx) =>
      trx
        .insertInto("itemLedger")
        .values({
          itemId,
          quantity: 3,
          locationId: f.locationId,
          storageUnitId: binA,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect((await scrap(2)).error).toBeNull();
    expect(await ledger(itemId)).toEqual([
      [id, 6],
      [null, 3],
      [null, -2]
    ]);
  });

  // A scrap that names no lot takes stock with no number; a number sent with
  // it would be ignored, and stock with no number scrapped in its place.
  test("refuses a scrap of a batch item that names a number but no lot", async () => {
    const itemId = await item("scrap-number", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      6
    );
    await seedBatch(f, (trx) =>
      trx
        .insertInto("itemLedger")
        .values({
          itemId,
          quantity: 3,
          locationId: f.locationId,
          storageUnitId: binA,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );

    const result = await adjust({
      adjustmentType: "Scrap",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      readableId: "LOT-1",
      scrapReasonId,
      quantity: 1
    });

    expect(result.error?.message).toBe(
      "Name the serial or lot to scrap by its row: send trackedEntityId"
    );
    expect(await ledger(itemId)).toEqual([
      [id, 6],
      [null, 3]
    ]);
  });

  // Given a new id, the move found no stock of that id to move and answered
  // success with no ledger row.
  test("refuses a move of a batch item to another storage unit that names no lot", async () => {
    const itemId = await item("move", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      6
    );

    const result = await adjust({
      adjustmentType: "Set Quantity",
      itemId,
      locationId: f.locationId,
      originalStorageUnitId: binA,
      storageUnitId: binB,
      quantity: 6
    });

    expect(result.error?.message).toBe(
      "Name the serial or lot to move to another storage unit: send trackedEntityId"
    );
    expect(await ledger(itemId)).toEqual([[id, 6]]);
  });

  // An id that names nothing found no stock of it to move and answered
  // success with no ledger row.
  test("refuses a move to another storage unit of a lot no entity has", async () => {
    const itemId = await item("move-unknown", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      6
    );

    const result = await adjust({
      adjustmentType: "Set Quantity",
      itemId,
      locationId: f.locationId,
      originalStorageUnitId: binA,
      storageUnitId: binB,
      trackedEntityId: `${itemId}-unknown`,
      quantity: 6
    });

    expect(result.error?.message).toBe("Tracked entity not found");
    expect(await ledger(itemId)).toEqual([[id, 6]]);
  });

  // The quantities page mints an id for an adjustment it does not open on a
  // row, so a decrease with an id that names nothing takes the lot by number.
  test("takes a decrease with a new id from the lot of its number in the bin", async () => {
    const itemId = await item("decrease-minted", "Batch");
    const id = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      6
    );

    const result = await adjust({
      adjustmentType: "Negative Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: `${itemId}-minted`,
      readableId: "LOT-1",
      quantity: 2
    });

    expect(result.error).toBeNull();
    expect(await ledger(itemId)).toEqual([
      [id, 6],
      [id, -2]
    ]);
  });

  // An API or MCP caller may name no lot and no number: the lot it would
  // start has no batch number to trace it by.
  test("refuses an increase of a batch item that names no lot and no number", async () => {
    const itemId = await item("no-number", "Batch");

    const result = await adjust({
      adjustmentType: "Positive Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      quantity: 5
    });

    expect(result.error?.message).toBe("Batch number is required");
    expect(await ledger(itemId)).toEqual([]);
  });

  /** Scraps the whole lot from bin A, as the quantities page does. */
  async function scrapLot(itemId: string, lotId: string) {
    const result = await adjust({
      adjustmentType: "Scrap",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: lotId,
      scrapReasonId,
      quantity: 0
    });
    expect(result.error).toBeNull();
  }

  const statusOf = async (lotId: string) =>
    (
      await f.db
        .selectFrom("trackedEntity")
        .select("status")
        .where("id", "=", lotId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).status;

  // The reversal booked the restored quantity against the payload's item,
  // and set the other item's lot Available.
  test("refuses an unscrap of another item's scrapped lot", async () => {
    const named = await item("unscrap-named", "Batch");
    const other = await item("unscrap-other", "Batch");
    const lotId = await lot(
      other,
      { locationId: f.locationId, storageUnitId: binA },
      4
    );
    await scrapLot(other, lotId);

    const result = await adjust({
      adjustmentType: "Unscrap",
      itemId: named,
      trackedEntityId: lotId,
      quantity: 0
    });

    expect(result.error?.message).toBe(
      "The tracked entity is not of this item"
    );
    expect(await ledger(named)).toEqual([]);
    expect(await ledger(other)).toEqual([
      [lotId, 4],
      [lotId, -4]
    ]);
    expect(await statusOf(lotId)).toBe("Scrapped");
  });

  test("unscraps a lot with no location into the bin its scrap left", async () => {
    const itemId = await item("unscrap", "Batch");
    const lotId = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      4
    );
    await scrapLot(itemId, lotId);

    const result = await adjust({
      adjustmentType: "Unscrap",
      itemId,
      trackedEntityId: lotId,
      quantity: 0
    });

    expect(result.error).toBeNull();
    const restored = await f.db
      .selectFrom("itemLedger")
      .select(["locationId", "storageUnitId", "quantity"])
      .where("itemId", "=", itemId)
      .where("companyId", "=", f.companyId)
      .where("entryType", "=", "Positive Adjmt.")
      .where("documentType", "=", "Scrap")
      .execute();
    expect(
      restored.map((row) => ({ ...row, quantity: Number(row.quantity) }))
    ).toEqual([{ locationId: f.locationId, storageUnitId: binA, quantity: 4 }]);
    expect(await statusOf(lotId)).toBe("Available");
  });

  test("lets one of two concurrent unscraps of a lot restore it", async ({
    connect
  }) => {
    const itemId = await item("unscrap-race", "Batch");
    const lotId = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      4
    );
    await scrapLot(itemId, lotId);

    const unscrap = (db: Company["db"]) =>
      adjust(
        {
          adjustmentType: "Unscrap",
          itemId,
          trackedEntityId: lotId,
          quantity: 0
        },
        db
      );
    const results = await raceBehindRowLock(
      connect,
      { table: "trackedEntity", id: lotId },
      [unscrap, unscrap]
    );

    expect(
      results.map((result) => result.error?.message ?? null).sort()
    ).toEqual(
      [null, "Only scrapped tracked entities can be unscrapped"].sort()
    );
    expect(await ledger(itemId)).toEqual([
      [lotId, 4],
      [lotId, -4],
      [lotId, 4]
    ]);
  });

  // A serial is one unit: the page caps what it sends, but the posting must
  // refuse a second unit of a serial that is already in stock.
  test("refuses an increase that gives a serial in stock a second unit", async () => {
    const itemId = await item("serial-second", "Serial");
    const serialId = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      1
    );

    const positive = await adjust({
      adjustmentType: "Positive Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: serialId,
      quantity: 1
    });
    const setElsewhere = await adjust({
      adjustmentType: "Set Quantity",
      itemId,
      locationId: f.locationId,
      storageUnitId: binB,
      trackedEntityId: serialId,
      quantity: 1
    });

    expect([positive.error?.message, setElsewhere.error?.message]).toEqual([
      "Serial items can only have a quantity of 1",
      "Serial items can only have a quantity of 1"
    ]);
    expect(await ledger(itemId)).toEqual([[serialId, 1]]);
  });

  test("drains a serial with a decrease", async () => {
    const itemId = await item("serial-drain", "Serial");
    const serialId = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      1
    );

    const result = await adjust({
      adjustmentType: "Negative Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: serialId,
      quantity: 1
    });

    expect(result.error).toBeNull();
    expect(await ledger(itemId)).toEqual([
      [serialId, 1],
      [serialId, -1]
    ]);
    expect(await statusOf(serialId)).toBe("Consumed");
  });

  test("creates a new serial from one unit that names no id", async () => {
    const itemId = await item("serial-new", "Serial");

    const result = await adjust({
      adjustmentType: "Positive Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      readableId: "SN-NEW",
      quantity: 1
    });

    expect(result.error).toBeNull();
    const rows = await f.db
      .selectFrom("itemLedger as il")
      .innerJoin("trackedEntity as te", "te.id", "il.trackedEntityId")
      .select(["il.quantity", "te.readableId", "te.quantity as unit"])
      .where("il.itemId", "=", itemId)
      .where("il.companyId", "=", f.companyId)
      .execute();
    expect(
      rows.map((row) => ({
        ...row,
        quantity: Number(row.quantity),
        unit: Number(row.unit)
      }))
    ).toEqual([{ quantity: 1, readableId: "SN-NEW", unit: 1 }]);
  });

  // Each increase alone leaves one unit; read before the other committed,
  // both pass and the serial ends with two.
  test("lets one of two concurrent increases of a drained serial book its unit", async ({
    connect
  }) => {
    const itemId = await item("serial-race", "Serial");
    const serialId = await lot(
      itemId,
      { locationId: f.locationId, storageUnitId: binA },
      1
    );
    const drained = await adjust({
      adjustmentType: "Negative Adjmt.",
      itemId,
      locationId: f.locationId,
      storageUnitId: binA,
      trackedEntityId: serialId,
      quantity: 1
    });
    expect(drained.error).toBeNull();

    const increase = (db: Company["db"]) =>
      adjust(
        {
          adjustmentType: "Positive Adjmt.",
          itemId,
          locationId: f.locationId,
          storageUnitId: binA,
          trackedEntityId: serialId,
          quantity: 1
        },
        db
      );
    const results = await raceBehindRowLock(
      connect,
      { table: "trackedEntity", id: serialId },
      [increase, increase]
    );

    expect(
      results.map((result) => result.error?.message ?? null).sort()
    ).toEqual([null, "Serial items can only have a quantity of 1"].sort());
    expect(await ledger(itemId)).toEqual([
      [serialId, 1],
      [serialId, -1],
      [serialId, 1]
    ]);
  });
});
