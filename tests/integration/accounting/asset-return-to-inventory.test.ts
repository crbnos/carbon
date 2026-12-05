// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Returning a capitalized unit to inventory: the asset leaves the books at its
// net book value, and the same serial comes back into stock worth that.

import { expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { invokeAssetTransfer } from "~/modules/accounting/accounting.server";

/** A serial unit in stock at `bin`, worth 1,000 and capitalized as an asset:
 *  700 net of 300 of depreciation, unless `accumulatedDepreciation` says. */
async function capitalizedUnit(
  f: Company,
  client: Parameters<typeof operationContext>[1],
  { accumulatedDepreciation = 300 } = {}
) {
  const { companyId, prefix, locationId } = f;
  const id = (name: string) => `${prefix}-${name}`;
  const itemId = id("lift");
  const unitId = id("unit");
  const bin = id("bin");
  const classId = id("class");
  await seed(f, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        ["fleet", "accumulated", "other"].map((name) => ({
          id: id(name),
          name,
          class: "Asset" as const,
          incomeBalance: "Balance Sheet" as const,
          companyGroupId: f.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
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
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: classId,
        name: "Rental Fleet",
        assetAccountId: id("fleet"),
        accumulatedDepreciationAccountId: id("accumulated"),
        depreciationExpenseAccountId: id("other"),
        writeOffAccountId: id("other"),
        writeDownAccountId: id("other"),
        lossOnDisposalAccountId: id("other"),
        gainOnDisposalAccountId: id("other"),
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: bin,
        name: "A1",
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: `${prefix}-LIFT`,
        name: "Scissor lift",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 1000 })
      .where("itemId", "=", itemId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        id: unitId,
        readableId: "SN-1",
        itemId,
        quantity: 1,
        sourceDocument: "Item",
        sourceDocumentId: itemId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId,
        quantity: 1,
        locationId,
        storageUnitId: bin,
        trackedEntityId: unitId,
        postingDate: f.today,
        companyId
      })
      .execute();
    await trx
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Positive Adjmt.",
        costLedgerType: "Direct Cost",
        itemId,
        quantity: 1,
        cost: 1000,
        remainingQuantity: 1,
        trackedEntityId: unitId,
        postingDate: f.today,
        companyId
      })
      .execute();
  });

  const ctx = operationContext(f, client, USER);
  const capitalized = unwrap(
    await invokeAssetTransfer(ctx, {
      type: "capitalize",
      itemId,
      trackedEntityId: unitId,
      locationId,
      fixedAssetClassId: classId,
      transferDate: f.today
    })
  );
  const assetId = capitalized.fixedAssetId;
  await f.db
    .updateTable("fixedAsset")
    .set({ status: "Active", accumulatedDepreciation })
    .where("id", "=", assetId)
    .execute();

  return {
    id,
    itemId,
    unitId,
    bin,
    assetId,
    returnToStock: () =>
      invokeAssetTransfer(ctx, {
        type: "return",
        fixedAssetId: assetId,
        locationId,
        storageUnitId: bin,
        transferDate: f.today
      }),
    /** The asset, the unit and where its stock is. */
    state: async () => {
      const asset = await f.db
        .selectFrom("fixedAsset")
        .select(["status", "disposalMethod"])
        .where("id", "=", assetId)
        .executeTakeFirstOrThrow();
      const unit = await f.db
        .selectFrom("trackedEntity")
        .select("status")
        .where("id", "=", unitId)
        .executeTakeFirstOrThrow();
      const stock = await f.db
        .selectFrom("itemLedger")
        .select((eb) => [
          "storageUnitId",
          eb.fn.sum<string>("quantity").as("quantity")
        ])
        .where("trackedEntityId", "=", unitId)
        .where("companyId", "=", companyId)
        .groupBy("storageUnitId")
        .execute();
      return {
        asset: asset.status,
        disposalMethod: asset.disposalMethod,
        unit: unit.status,
        stock: stock.map((row) => [row.storageUnitId, Number(row.quantity)])
      };
    }
  };
}

const CAPITALIZED = (bin: string) => ({
  asset: "Active",
  disposalMethod: null,
  unit: "Consumed",
  stock: [[bin, 0]]
});

test("the unit comes back into stock at the asset's net book value", async ({
  company,
  client
}) => {
  const unit = await capitalizedUnit(company, client);
  expect(await unit.state()).toEqual(CAPITALIZED(unit.bin));

  const returned = unwrap(await unit.returnToStock());

  expect(await unit.state()).toEqual({
    asset: "Disposed",
    disposalMethod: "Transfer to Inventory",
    unit: "Available",
    stock: [[unit.bin, 1]]
  });
  const transfer = await company.db
    .selectFrom("fixedAssetTransfer")
    .select(["type", "status", "amount", "journalId"])
    .where("id", "=", returned.id!)
    .executeTakeFirstOrThrow();
  // 1,000 less 300 of depreciation.
  expect({ ...transfer, amount: Number(transfer.amount) }).toEqual({
    type: "Return to Inventory",
    status: "Posted",
    amount: 700,
    journalId: expect.any(String)
  });
  const layers = await company.db
    .selectFrom("costLedger")
    .select(["cost", "quantity", "remainingQuantity", "trackedEntityId"])
    .where("itemId", "=", unit.itemId)
    .where("companyId", "=", company.companyId)
    .where("remainingQuantity", ">", 0)
    .execute();
  expect(
    layers.map((layer) => [
      Number(layer.cost),
      Number(layer.quantity),
      Number(layer.remainingQuantity),
      layer.trackedEntityId
    ])
  ).toEqual([[700, 1, 1, unit.unitId]]);
  // Stock is worth 700 and the depreciation is cleared, against the 1,000 the
  // asset cost.
  const lines = await company.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", transfer.journalId!)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    Object.fromEntries(
      lines.map((line) => [line.accountId, Number(line.amount)])
    )
  ).toEqual({
    [company.account("inventory")]: 700,
    [unit.id("accumulated")]: 300,
    [unit.id("fleet")]: -1000
  });
  expect(lines).toHaveLength(3);
});

test("an asset is returned once", async ({ company, client }) => {
  const unit = await capitalizedUnit(company, client);
  unwrap(await unit.returnToStock());
  const before = await unit.state();

  expect(expectRefusal(await unit.returnToStock())).toMatchObject({
    category: "validation",
    message: expect.stringMatching(
      /is Disposed; only an Active or Fully Depreciated asset can be returned to inventory$/
    )
  });
  expect(await unit.state()).toEqual(before);
});

test.for(["Pending", "On Rent"] as const)(
  "a unit whose rental line is %s belongs to the agreement",
  async (status, { company, client }) => {
    const unit = await capitalizedUnit(company, client);
    await seed(company, async (trx) => {
      await trx
        .insertInto("rentalAgreement")
        .values({
          id: unit.id("agreement"),
          rentalAgreementId: "RA-1",
          customerId: company.customerId,
          locationId: company.locationId,
          currencyCode: "USD",
          discountRate: 0,
          startDate: company.today,
          billingCycle: "Monthly",
          billingTiming: "Advance",
          status: "Active",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("rentalAgreementLine")
        .values({
          rentalAgreementId: unit.id("agreement"),
          itemId: unit.itemId,
          fixedAssetId: unit.assetId,
          trackedEntityId: unit.unitId,
          rateUnit: "Month",
          rate: 300,
          lessorClassification: "Rental",
          status,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    expect(expectRefusal(await unit.returnToStock())).toMatchObject({
      message: expect.stringContaining("RA-1")
    });
    expect(await unit.state()).toEqual(CAPITALIZED(unit.bin));
  }
);

test("a unit out of service is returned to service first", async ({
  company,
  client
}) => {
  const unit = await capitalizedUnit(company, client);
  await company.db
    .updateTable("fixedAsset")
    .set({ outOfServiceSince: company.today, outOfServiceReason: "Repair" })
    .where("id", "=", unit.assetId)
    .execute();

  expect(expectRefusal(await unit.returnToStock())).toMatchObject({
    category: "validation",
    message: expect.stringMatching(
      /is out of service; return it to service first$/
    )
  });
  expect(await unit.state()).toEqual(CAPITALIZED(unit.bin));
});

test("an asset depreciated below zero is not returned", async ({
  company,
  client
}) => {
  const unit = await capitalizedUnit(company, client, {
    accumulatedDepreciation: 1000.01
  });

  expect(expectRefusal(await unit.returnToStock())).toMatchObject({
    category: "validation",
    message: expect.stringMatching(/has a negative net book value$/)
  });
  expect(await unit.state()).toEqual(CAPITALIZED(unit.bin));
});

test("a fully depreciated asset comes back worth nothing", async ({
  company,
  client
}) => {
  const unit = await capitalizedUnit(company, client, {
    accumulatedDepreciation: 1000
  });

  const returned = unwrap(await unit.returnToStock());

  const layer = await company.db
    .selectFrom("costLedger")
    .select(["cost", "remainingQuantity"])
    .where("documentId", "=", returned.id!)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect([Number(layer.cost), Number(layer.remainingQuantity)]).toEqual([0, 1]);
});
