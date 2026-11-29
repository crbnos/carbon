// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.
// Scanning units into a Draft inventory count: each row of the spec's scan
// table (.ai/specs/2026-10-30-inventory-count-tracked-units.md).

import {
  generateInventoryCountLines,
  importInventoryCountRows,
  postInventoryCount,
  recordInventoryCountUnit,
  removeInventoryCountUnit
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { createCompany, type Company, seed, USER } from "./fixtures/company";
import { countUnits, draftCount } from "./fixtures/count-units";
import { type Db } from "./fixtures/database";
import { expect, test } from "./test";

async function setup(db: Db) {
  const f = await createCompany(db);
  const units = await countUnits(f);
  const countId = await draftCount(f, "1", (args) =>
    generateInventoryCountLines(f.db, args)
  );
  const scan = (args: {
    storageUnitId: string | null;
    code: string;
    itemId?: string;
    quantity?: number;
  }) =>
    recordInventoryCountUnit(f.db, {
      inventoryCountId: countId,
      companyId: f.companyId,
      userId: USER,
      ...args
    });
  return { f, units, countId, scan };
}

async function lineOf(company: Company, lineId: string) {
  return company.db
    .selectFrom("inventoryCountLine")
    .select([
      "storageUnitId",
      "trackedEntityId",
      "readableId",
      "systemQuantity",
      "countedQuantity",
      "foundDuringCount"
    ])
    .where("id", "=", lineId)
    .executeTakeFirstOrThrow();
}

test("a serial expected in the bin is counted Found", async ({ db }) => {
  const { f, units, scan } = await setup(db);
  const result = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-1")
  });
  expect(result?.outcome).toBe("counted");
  if (result?.outcome !== "counted") return;
  expect(await lineOf(f, result.lineId)).toMatchObject({
    trackedEntityId: units.entity("SN-1"),
    countedQuantity: 1,
    foundDuringCount: false
  });
});

test("scanning a counted serial again changes nothing", async ({ db }) => {
  const { units, scan } = await setup(db);
  await scan({ storageUnitId: units.binA, code: units.number("SN-1") });
  const again = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-1")
  });
  expect(again?.outcome).toBe("alreadyCounted");
});

test("a serial expected in another bin adds an Unexpected line in this bin", async ({
  db
}) => {
  const { f, units, scan } = await setup(db);
  const result = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-3")
  });
  expect(result?.outcome).toBe("added");
  if (result?.outcome !== "added") return;
  expect(await lineOf(f, result.lineId)).toMatchObject({
    storageUnitId: units.binA,
    trackedEntityId: units.entity("SN-3"),
    systemQuantity: 0,
    countedQuantity: 1,
    foundDuringCount: true
  });
});

test("a batch number asks for its quantity, then counts it", async ({ db }) => {
  const { f, units, scan } = await setup(db);
  const first = await scan({
    storageUnitId: units.binA,
    code: units.number("LOT-1")
  });
  expect(first).toEqual({
    outcome: "needsQuantity",
    itemId: units.batchItemId
  });
  const second = await scan({
    storageUnitId: units.binA,
    code: units.number("LOT-1"),
    quantity: 7
  });
  expect(second?.outcome).toBe("counted");
  if (second?.outcome !== "counted") return;
  expect((await lineOf(f, second.lineId)).countedQuantity).toBe(7);
});

test("an unknown number asks for the item, then adds a new unit", async ({
  db
}) => {
  const { f, units, scan } = await setup(db);
  const code = units.number("SN-NEW");
  expect(await scan({ storageUnitId: units.binA, code })).toEqual({
    outcome: "unknown"
  });
  const added = await scan({
    storageUnitId: units.binA,
    code,
    itemId: units.serialItemId
  });
  expect(added?.outcome).toBe("added");
  if (added?.outcome !== "added") return;
  expect(await lineOf(f, added.lineId)).toMatchObject({
    trackedEntityId: null,
    readableId: code,
    countedQuantity: 1,
    foundDuringCount: true
  });
});

test("an item code of a serial item asks for the serial", async ({ db }) => {
  const { f, units, scan } = await setup(db);
  expect(
    await scan({ storageUnitId: units.binA, code: `${f.prefix}-SER` })
  ).toEqual({ outcome: "needsUnitNumber", itemId: units.serialItemId });
});

test("a storage unit of another location is refused", async ({ db }) => {
  const { f, units, scan } = await setup(db);
  const elsewhere = `${f.prefix}-elsewhere`;
  await f.db
    .insertInto("storageUnit")
    .values({
      id: elsewhere,
      name: "Elsewhere",
      locationId: f.otherLocationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  expect(
    await scan({ storageUnitId: elsewhere, code: units.number("SN-1") })
  ).toEqual({ outcome: "wrongStorageUnit" });
});

test("only an added line can be removed, and only on a Draft count", async ({
  db
}) => {
  const { f, units, countId, scan } = await setup(db);
  const counted = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-1")
  });
  const added = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-3")
  });
  if (counted?.outcome !== "counted" || added?.outcome !== "added") {
    throw new Error("setup failed");
  }
  expect(
    await removeInventoryCountUnit(f.db, {
      lineId: counted.lineId,
      companyId: f.companyId
    })
  ).toBeUndefined();
  expect(
    await removeInventoryCountUnit(f.db, {
      lineId: added.lineId,
      companyId: f.companyId
    })
  ).toEqual({ id: added.lineId });
  const again = await scan({
    storageUnitId: units.binA,
    code: units.number("SN-3")
  });
  if (again?.outcome !== "added") throw new Error("setup failed");

  await f.db
    .updateTable("inventoryCount")
    .set({ status: "Pending" })
    .where("id", "=", countId)
    .execute();
  expect(
    await scan({ storageUnitId: units.binA, code: units.number("SN-2") })
  ).toBeNull();
  expect(
    await removeInventoryCountUnit(f.db, {
      lineId: again.lineId,
      companyId: f.companyId
    })
  ).toBeUndefined();
});

test("an import counts the units it lists and marks the rest of the bin Missing", async ({
  db
}) => {
  const { f, units, countId } = await setup(db);
  const result = await importInventoryCountRows(f.db, {
    inventoryCountId: countId,
    companyId: f.companyId,
    userId: USER,
    rows: [
      {
        line: 2,
        item: `${f.prefix}-SER`,
        storageUnit: "A1",
        code: units.number("SN-1"),
        quantity: 1
      }
    ]
  });
  expect(result).toEqual({ counted: 2, added: 0, removed: 0 });
  const counted = await f.db
    .selectFrom("inventoryCountLine")
    .select(["trackedEntityId", "countedQuantity"])
    .where("inventoryCountId", "=", countId)
    .where("itemId", "=", units.serialItemId)
    .orderBy("trackedEntityId")
    .execute();
  expect(counted).toEqual([
    { trackedEntityId: units.entity("SN-1"), countedQuantity: 1 },
    { trackedEntityId: units.entity("SN-2"), countedQuantity: 0 },
    // SN-3 is in B2, which the file does not name.
    { trackedEntityId: units.entity("SN-3"), countedQuantity: null }
  ]);
});

test("an import with an error writes nothing", async ({ db }) => {
  const { f, units, countId } = await setup(db);
  const result = await importInventoryCountRows(f.db, {
    inventoryCountId: countId,
    companyId: f.companyId,
    userId: USER,
    rows: [
      {
        line: 2,
        item: `${f.prefix}-SER`,
        storageUnit: "A1",
        code: units.number("SN-1"),
        quantity: 1
      },
      {
        line: 3,
        item: `${f.prefix}-SER`,
        storageUnit: "Nowhere",
        code: units.number("SN-2"),
        quantity: 1
      }
    ]
  });
  expect(result).toEqual({
    errors: [
      { line: 3, message: 'Unknown storage unit "Nowhere" at this location' }
    ]
  });
  const anyCounted = await f.db
    .selectFrom("inventoryCountLine")
    .select("id")
    .where("inventoryCountId", "=", countId)
    .where("countedQuantity", "is not", null)
    .execute();
  expect(anyCounted).toEqual([]);
});

test("the snapshot leaves out a unit with no stock left in a bin", async ({
  company,
  db
}) => {
  const units = await countUnits(company);
  // SN-3 leaves B2.
  await db
    .insertInto("itemLedger")
    .values({
      postingDate: company.today,
      entryType: "Negative Adjmt.",
      itemId: units.serialItemId,
      locationId: company.locationId,
      storageUnitId: units.binB,
      trackedEntityId: units.entity("SN-3"),
      quantity: -1,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const countId = await draftCount(company, "1", (args) =>
    generateInventoryCountLines(db, args)
  );
  const lines = await db
    .selectFrom("inventoryCountLine")
    .select("trackedEntityId")
    .where("inventoryCountId", "=", countId)
    .where("trackedEntityId", "=", units.entity("SN-3"))
    .execute();
  expect(lines).toEqual([]);
});

test("a batch scan spreads its count over the batch's parts in the bin", async ({
  company,
  db
}) => {
  const units = await countUnits(company);
  // A second part of LOT-1 (a split keeps the number) holds 4 in A1.
  await db
    .insertInto("trackedEntity")
    .values({
      id: `${company.prefix}-te-LOT-1b`,
      readableId: units.number("LOT-1"),
      itemId: units.batchItemId,
      quantity: 4,
      status: "Available",
      sourceDocument: "Item",
      sourceDocumentId: units.batchItemId,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  await db
    .insertInto("itemLedger")
    .values({
      postingDate: company.today,
      entryType: "Positive Adjmt.",
      itemId: units.batchItemId,
      locationId: company.locationId,
      storageUnitId: units.binA,
      trackedEntityId: `${company.prefix}-te-LOT-1b`,
      quantity: 4,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const countId = await draftCount(company, "1", (args) =>
    generateInventoryCountLines(db, args)
  );
  const result = await recordInventoryCountUnit(db, {
    inventoryCountId: countId,
    companyId: company.companyId,
    userId: USER,
    storageUnitId: units.binA,
    code: units.number("LOT-1"),
    quantity: 14
  });
  expect(result?.outcome).toBe("counted");
  const parts = await db
    .selectFrom("inventoryCountLine")
    .select(["systemQuantity", "countedQuantity"])
    .where("inventoryCountId", "=", countId)
    .where("itemId", "=", units.batchItemId)
    .execute();
  expect(parts).toHaveLength(2);
  for (const part of parts) {
    expect(part.countedQuantity).toBe(part.systemQuantity);
  }
});

test("a new batch number counted in 2 bins posts as one batch", async ({
  company,
  db
}) => {
  const units = await countUnits(company);
  const countId = await draftCount(company, "1", (args) =>
    generateInventoryCountLines(db, args)
  );
  const code = units.number("LOT-NEW");
  for (const [storageUnitId, quantity] of [
    [units.binA, 3],
    [units.binB, 2]
  ] as const) {
    const result = await recordInventoryCountUnit(db, {
      inventoryCountId: countId,
      companyId: company.companyId,
      userId: USER,
      storageUnitId,
      code,
      itemId: units.batchItemId,
      quantity
    });
    expect(result?.outcome).toBe("added");
  }
  await db
    .updateTable("inventoryCount")
    .set({ status: "Pending" })
    .where("id", "=", countId)
    .execute();
  const posted = await invokePosting(
    company.service,
    "post-inventory-count",
    { inventoryCountId: countId },
    postInventoryCount
  );
  expect(posted.error).toBeNull();
  const batches = await db
    .selectFrom("trackedEntity")
    .select("quantity")
    .where("companyId", "=", company.companyId)
    .where("readableId", "=", code)
    .execute();
  expect(batches).toEqual([{ quantity: 5 }]);
});

test("a Non-Inventory item is refused", async ({ db }) => {
  const { f, scan } = await setup(db);
  await seed(f, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: `${f.prefix}-non`,
        readableId: `${f.prefix}-NON`,
        name: "Service fee",
        type: "Part",
        itemTrackingType: "Non-Inventory",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  const result = await scan({
    storageUnitId: null,
    code: `${f.prefix}-NON`,
    quantity: 2
  });
  expect(result).toEqual({
    outcome: "notInventory",
    itemId: `${f.prefix}-non`
  });
});
