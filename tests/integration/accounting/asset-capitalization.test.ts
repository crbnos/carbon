// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { type Charge, createCharge } from "@tests/helpers/charge";
import { insertAccountDefaults, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  postAssetTransfer,
  previewAssetCapitalization
} from "~/modules/accounting/accounting.service";
import {
  previewSerialUnitCosts,
  recostSerialUnit
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

// A FIFO serial item whose unit cost (100) is NOT what either unit carries:
// one unit has its own layer at 60, the other has none and the item's unit
// cost is the fallback. The company has no accounting cutover, so every
// journal is Provisional; a Retained Earnings (Equity) account is there to
// credit an entered cost to.
async function capitalizationFixture(f: Charge, unitCost: number) {
  const { db, companyId } = f;
  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  const companyGroupId = company.companyGroupId;
  if (!companyGroupId) throw new Error("Expected a company group");
  const retainedEarnings = f.account("retained-earnings");
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id: retainedEarnings,
        name: "Retained Earnings",
        class: "Equity",
        incomeBalance: "Balance Sheet",
        companyGroupId,
        createdBy: "system"
      })
      .execute();
    await insertAccountDefaults(trx, companyId, f.account("bank"));
    await trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: null })
      .where("id", "=", companyId)
      .execute();
  });

  const item = await db
    .insertInto("item")
    .values({
      readableId: `${companyId}-RW`,
      name: "Reaction Wheel",
      type: "Part",
      itemTrackingType: "Serial",
      replenishmentSystem: "Buy",
      companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db.deleteFrom("itemCost").where("itemId", "=", item.id).execute();
  await db
    .insertInto("itemCost")
    .values({
      itemId: item.id,
      costingMethod: "FIFO",
      unitCost,
      companyId,
      createdBy: "system"
    })
    .execute();

  const location = await db
    .insertInto("location")
    .values({
      name: "Plant",
      addressLine1: "1 Main St",
      city: "Springfield",
      postalCode: "00000",
      timezone: "America/New_York",
      companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const assetClass = await db
    .insertInto("fixedAssetClass")
    .values({
      name: "Rental Fleet",
      assetAccountId: f.account("expense"),
      accumulatedDepreciationAccountId: f.account("expense"),
      depreciationExpenseAccountId: f.account("expense"),
      writeOffAccountId: f.account("expense"),
      writeDownAccountId: f.account("expense"),
      lossOnDisposalAccountId: f.account("expense"),
      gainOnDisposalAccountId: f.account("income"),
      companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  await db
    .insertInto("sequence")
    .values([
      { table: "fixedAsset", name: "Fixed Asset", prefix: "FA", companyId },
      {
        table: "fixedAssetTransfer",
        name: "Fixed Asset Transfer",
        prefix: "FAT",
        companyId
      }
    ])
    .execute();

  const unit = async (readableId: string) => {
    const entity = await db
      .insertInto("trackedEntity")
      .values({
        readableId,
        itemId: item.id,
        quantity: 1,
        sourceDocument: "Item",
        sourceDocumentId: item.id,
        companyId,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId: item.id,
        quantity: 1,
        locationId: location.id,
        trackedEntityId: entity.id,
        postingDate: "2026-01-01",
        companyId
      })
      .execute();
    return entity.id;
  };

  return {
    itemId: item.id,
    locationId: location.id,
    assetClass,
    retainedEarnings,
    unit
  };
}

// The system, as the posting functions ran these before they moved to the ERP.
const context = (f: Charge) =>
  createServiceContext({
    actor: { type: "system", onBehalfOf: "system" },
    company: { id: f.companyId, groupId: "" },
    caller: unavailable(),
    system: unavailable,
    pg: () => f.db,
    kv: unavailable
  });

function unavailable(): never {
  return new Proxy({} as never, {
    get() {
      throw new Error("A posting body reads only the database");
    }
  });
}

async function preview(f: Charge, trackedEntityId: string) {
  const result = await invokePosting(
    context(f),
    "preview-asset-capitalization",
    {
      trackedEntityId
    },
    previewAssetCapitalization
  );
  if (result.error) throw result.error;
  return result.data.cost;
}

test("the preview is the cost capitalize books, and consumes nothing", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 100);
  const serial = await c.unit("SN-1");
  const layer = await db
    .insertInto("costLedger")
    .values({
      itemLedgerType: "Positive Adjmt.",
      costLedgerType: "Direct Cost",
      itemId: c.itemId,
      quantity: 1,
      cost: 60,
      remainingQuantity: 1,
      postingDate: "2026-01-01",
      trackedEntityId: serial,
      companyId: charge.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  // The unit's own layer, not the item's unit cost.
  expect(await preview(charge, serial)).toEqual(60);
  const untouched = await db
    .selectFrom("costLedger")
    .select("remainingQuantity")
    .where("id", "=", layer.id)
    .executeTakeFirstOrThrow();
  expect(Number(untouched.remainingQuantity)).toEqual(1);

  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-02"
    },
    postAssetTransfer
  );
  if (posted.error) throw posted.error;
  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", posted.data.fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(Number(asset.acquisitionCost)).toEqual(60);
});

test("a unit with no cost in inventory is refused, not capitalized at zero", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  const serial = await c.unit("SN-2");

  expect(await preview(charge, serial)).toEqual(0);

  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-02"
    },
    postAssetTransfer
  );
  expect(posted.error?.message).toMatch(/SN-2 has no cost in inventory/);

  // Rolled back: no asset, the unit still Available and in stock.
  const assets = await db
    .selectFrom("fixedAsset")
    .select("id")
    .where("companyId", "=", charge.companyId)
    .execute();
  expect(assets).toHaveLength(0);
  const entity = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serial)
    .executeTakeFirstOrThrow();
  expect(entity.status).toEqual("Available");
});

test("a unit with no cost in inventory is capitalized at the cost entered for it", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  const serial = await c.unit("SN-3");

  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-02",
      cost: 4200,
      offsetAccountId: c.retainedEarnings
    },
    postAssetTransfer
  );
  if (posted.error) throw posted.error;

  const asset = await db
    .selectFrom("fixedAsset")
    .select(["acquisitionCost", "status"])
    .where("id", "=", posted.data.fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(Number(asset.acquisitionCost)).toEqual(4200);
  expect(asset.status).toEqual("Active");
  const transfer = await db
    .selectFrom("fixedAssetTransfer")
    .select(["amount", "type", "status"])
    .where("fixedAssetId", "=", posted.data.fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(Number(transfer.amount)).toEqual(4200);
  expect(transfer.type).toEqual("Capitalization");
  expect(transfer.status).toEqual("Posted");
  // Before the cutover the journal is Provisional and has no period.
  const journal = await db
    .selectFrom("journal")
    .innerJoin("fixedAssetTransfer", (join) =>
      join
        .onRef("fixedAssetTransfer.journalId", "=", "journal.id")
        .onRef("fixedAssetTransfer.companyId", "=", "journal.companyId")
    )
    .select(["journal.status", "journal.accountingPeriodId"])
    .where("fixedAssetTransfer.fixedAssetId", "=", posted.data.fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(journal.status).toEqual("Provisional");
  expect(journal.accountingPeriodId).toBeNull();
  // The unit left stock all the same.
  const entity = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serial)
    .executeTakeFirstOrThrow();
  expect(entity.status).toEqual("Consumed");
});

test("a cost entered for a unit that carries one is refused", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 100);
  const serial = await c.unit("SN-4");

  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-02",
      cost: 4200,
      offsetAccountId: c.retainedEarnings
    },
    postAssetTransfer
  );
  expect(posted.error?.message).toMatch(
    /SN-4 is carried in inventory at a cost/
  );
});

test("adjustCost raises a zero-cost asset's cost and brings it back to Active", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  // What Make to Asset leaves behind for a job with no WIP: an asset at
  // zero, which a depreciation run then marks Fully Depreciated.
  const asset = await db
    .insertInto("fixedAsset")
    .values({
      fixedAssetId: `${charge.companyId}-FA`,
      name: "Reaction Wheel SN-5",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      locationId: c.locationId,
      depreciationMethod: "Straight Line",
      usefulLifeMonths: 60,
      residualValuePercent: 20,
      acquisitionCost: 0,
      acquisitionDate: "2026-01-02",
      depreciationStartDate: "2026-01-02",
      status: "Fully Depreciated",
      quantity: 1,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const adjust = (amount: number) =>
    invokePosting(
      context(charge),
      "post-asset-transfer",
      {
        type: "adjustCost",
        fixedAssetId: asset.id,
        amount,
        offsetAccountId: c.retainedEarnings,
        locationId: c.locationId,
        transferDate: "2026-03-01"
      },
      postAssetTransfer
    );

  const first = await adjust(5000);
  if (first.error) throw first.error;
  const second = await adjust(250);
  if (second.error) throw second.error;

  const adjusted = await db
    .selectFrom("fixedAsset")
    .select(["acquisitionCost", "status"])
    .where("id", "=", asset.id)
    .executeTakeFirstOrThrow();
  expect(Number(adjusted.acquisitionCost)).toEqual(5250);
  expect(adjusted.status).toEqual("Active");

  const transfers = await db
    .selectFrom("fixedAssetTransfer")
    .select(["amount", "type", "sourceType", "status"])
    .where("fixedAssetId", "=", asset.id)
    .orderBy("transferId")
    .execute();
  expect(
    transfers.map((t) => [Number(t.amount), t.type, t.sourceType, t.status])
  ).toEqual([
    [5000, "Cost Adjustment", "Manual", "Posted"],
    [250, "Cost Adjustment", "Manual", "Posted"]
  ]);

  // A disposed asset is off the books; its cost cannot change.
  await db
    .updateTable("fixedAsset")
    .set({ status: "Disposed" })
    .where("id", "=", asset.id)
    .execute();
  const refused = await adjust(100);
  expect(refused.error?.message).toMatch(/is Disposed/);
});

test("each serial's inventory cost is what capitalizing it would book", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 100);
  const own = await c.unit("SN-6");
  const queued = await c.unit("SN-7");
  await db
    .insertInto("costLedger")
    .values([
      {
        itemLedgerType: "Positive Adjmt.",
        costLedgerType: "Direct Cost",
        itemId: c.itemId,
        quantity: 1,
        cost: 60,
        remainingQuantity: 1,
        postingDate: "2026-01-01",
        trackedEntityId: own,
        companyId: charge.companyId
      },
      {
        itemLedgerType: "Positive Adjmt.",
        costLedgerType: "Direct Cost",
        itemId: c.itemId,
        quantity: 1,
        cost: 40,
        remainingQuantity: 1,
        postingDate: "2026-01-01",
        companyId: charge.companyId
      }
    ])
    .execute();

  const listed = await invokePosting(
    context(charge),
    "preview-serial-unit-costs",
    {
      itemId: c.itemId,
      locationId: c.locationId
    },
    previewSerialUnitCosts
  );
  if (listed.error) throw listed.error;
  expect(listed.data.costs).toEqual({ [own]: 60, [queued]: 40 });
  expect(await preview(charge, own)).toEqual(60);
  expect(await preview(charge, queued)).toEqual(40);

  // A unit that has left stock is not listed.
  await db
    .insertInto("itemLedger")
    .values({
      entryType: "Negative Adjmt.",
      itemId: c.itemId,
      quantity: -1,
      locationId: c.locationId,
      trackedEntityId: queued,
      postingDate: "2026-01-03",
      companyId: charge.companyId
    })
    .execute();
  const after = await invokePosting(
    context(charge),
    "preview-serial-unit-costs",
    {
      itemId: c.itemId
    },
    previewSerialUnitCosts
  );
  if (after.error) throw after.error;
  expect(Object.keys(after.data.costs)).toEqual([own]);
});

// After the accounting cutover: the journal is Posted, and must sign each
// line by its own account's class.
async function withAccounting(
  f: Charge,
  c: Awaited<ReturnType<typeof capitalizationFixture>>
) {
  await f.db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: "2000-01-01" })
    .where("id", "=", f.companyId)
    .execute();
  return { retainedEarnings: c.retainedEarnings };
}

async function journalLines(f: Charge, journalId: string | null) {
  if (!journalId) throw new Error("Expected a journal");
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journalId)
    .orderBy("amount", "desc")
    .orderBy("accountId")
    .execute();
  return lines.map((line) => [line.accountId, Number(line.amount)]);
}

test("an entered cost and a cost adjustment credit Retained Earnings", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  const { retainedEarnings } = await withAccounting(charge, c);
  const serial = await c.unit("SN-8");

  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-02",
      cost: 4200,
      offsetAccountId: retainedEarnings
    },
    postAssetTransfer
  );
  if (posted.error) throw posted.error;
  const capitalization = await db
    .selectFrom("fixedAssetTransfer")
    .select("journalId")
    .where("id", "=", posted.data.id!)
    .executeTakeFirstOrThrow();
  // Dr the class asset account (an Expense-class account in this
  // fixture: +4200 is a debit) / Cr Retained Earnings (Equity: +4200 is
  // a credit).
  expect(await journalLines(charge, capitalization.journalId)).toEqual([
    [charge.account("expense"), 4200],
    [retainedEarnings, 4200]
  ]);

  const adjusted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "adjustCost",
      fixedAssetId: posted.data.fixedAssetId,
      amount: 800,
      offsetAccountId: retainedEarnings,
      locationId: c.locationId,
      transferDate: "2026-01-03"
    },
    postAssetTransfer
  );
  if (adjusted.error) throw adjusted.error;
  const adjustment = await db
    .selectFrom("fixedAssetTransfer")
    .select("journalId")
    .where("id", "=", adjusted.data.id!)
    .executeTakeFirstOrThrow();
  expect(await journalLines(charge, adjustment.journalId)).toEqual([
    [charge.account("expense"), 800],
    [retainedEarnings, 800]
  ]);

  // Without an offset account there is nothing to credit.
  const refused = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "adjustCost",
      fixedAssetId: posted.data.fixedAssetId,
      amount: 100,
      locationId: c.locationId,
      transferDate: "2026-01-03"
    },
    postAssetTransfer
  );
  expect(refused.error?.message).toMatch(/Choose the account/);
});

test("recosting a unit carried at zero gives it a layer of its own, booked from the offset", async ({
  db
}) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  const { retainedEarnings } = await withAccounting(charge, c);
  const serial = await c.unit("SN-9");
  // Completed by a job that recorded nothing: a layer at zero.
  await db
    .insertInto("costLedger")
    .values({
      itemLedgerType: "Output",
      costLedgerType: "Direct Cost",
      itemId: c.itemId,
      quantity: 1,
      cost: 0,
      remainingQuantity: 1,
      postingDate: "2026-01-01",
      companyId: charge.companyId
    })
    .execute();

  const recost = (unitCost: number) =>
    invokePosting(
      context(charge),
      "recost-serial-unit",
      {
        trackedEntityId: serial,
        unitCost,
        offsetAccountId: retainedEarnings,
        postingDate: "2026-01-02"
      },
      recostSerialUnit
    );

  const raised = await recost(500);
  if (raised.error) throw raised.error;
  expect(raised.data.previousCost).toEqual(0);
  // Dr inventory (Raw Materials, Asset) / Cr Retained Earnings (Equity).
  expect(await journalLines(charge, raised.data.journalId)).toEqual([
    [charge.account("bank"), 500],
    [retainedEarnings, 500]
  ]);

  const costs = await invokePosting(
    context(charge),
    "preview-serial-unit-costs",
    {
      itemId: c.itemId
    },
    previewSerialUnitCosts
  );
  if (costs.error) throw costs.error;
  expect(costs.data.costs).toEqual({ [serial]: 500 });

  // A write-down reverses the sides.
  const lowered = await recost(400);
  if (lowered.error) throw lowered.error;
  expect(lowered.data.previousCost).toEqual(500);
  expect(await journalLines(charge, lowered.data.journalId)).toEqual([
    [charge.account("bank"), -100],
    [retainedEarnings, -100]
  ]);
  expect((await recost(400)).error?.message).toMatch(
    /already carried at that cost/
  );

  // Capitalizing now moves the recosted value out of inventory.
  expect(await preview(charge, serial)).toEqual(400);
  const posted = await invokePosting(
    context(charge),
    "post-asset-transfer",
    {
      type: "capitalize",
      fixedAssetClassId: c.assetClass.id,
      itemId: c.itemId,
      trackedEntityId: serial,
      locationId: c.locationId,
      transferDate: "2026-01-03"
    },
    postAssetTransfer
  );
  if (posted.error) throw posted.error;
  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", posted.data.fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(Number(asset.acquisitionCost)).toEqual(400);
});

test("an Average item's unit cannot be recosted", async ({ db }) => {
  const charge = await createCharge(db);
  const c = await capitalizationFixture(charge, 0);
  await db
    .updateTable("itemCost")
    .set({ costingMethod: "Average" })
    .where("itemId", "=", c.itemId)
    .execute();
  const serial = await c.unit("SN-10");
  const result = await invokePosting(
    context(charge),
    "recost-serial-unit",
    {
      trackedEntityId: serial,
      unitCost: 500,
      postingDate: "2026-01-02"
    },
    recostSerialUnit
  );
  expect(result.error?.message).toMatch(/uses Average costing/);
});
