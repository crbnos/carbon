// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, unique } from "@carbon/testing/helpers";
import { setGoodsInStorage } from "../records/settings/goods-in-storage.ts";
import { type Carbon, test } from "../test.ts";

test.describe("quality.inspection", () => {
  test("a rejected lot that is used as is goes to its bin", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    // A part that is inspected when it is received.
    const inspected = await carbon.part.create();
    const plan = await carbon.inspectionPlan.create({ part: inspected });
    await inspected.requireReceiptInspection(plan);
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({
      part: inspected,
      purchaseQuantity: 4,
      supplierUnitPrice: 9
    });
    await order.finalize();
    const receipt = await order.receive();
    await receipt.post();
    await receipt.assert.hasStatus("Pending Inspection");

    const inspection = await receipt.inspect();
    const issue = await inspection.reject();
    await receipt.assert.hasStatus("Inspection Failed");
    await issue.dispose("Use As Is");
    await issue.start();
    await issue.complete();

    const transfer = await receipt.putAway();
    await transfer.pick();
    await transfer.assert.hasStatus("Completed");
    await receipt.assert.hasStatus("Put Away");
  });

  test("received parts that need inspection go to the location's inspection storage unit", async ({
    page,
    baseURL,
    ui,
    carbon
  }) => {
    const inspection = await carbon.storageUnit.create();
    const rejected = await carbon.storageUnit.create();

    await setGoodsInStorage(
      { app: createApp(page, baseURL ?? ""), ui },
      "Headquarters",
      { inspection: inspection.name, rejected: rejected.name }
    );
    await ui.sees("Goods-in storage updated");

    const receipt = await receiveInspected(carbon, 4);
    await receipt.assert.receivesInto(inspection.name);
  });

  test("a lot accepted in part puts away what passed, and its receipt can no longer be voided", async ({
    carbon
  }) => {
    const receipt = await receiveInspected(carbon, 25);
    await receipt.post();

    const inspection = await receipt.inspect();
    await inspection.acceptPart(20);
    await receipt.assert.hasStatus("Partially Passed");
    // The 5 rejected are held under the issue the partial opened.
    await receipt.assert.cannotVoid(
      /^Cannot void: inspection .+ accepted part of this stock and holds the rest under its NCR\./
    );

    const transfer = await receipt.putAway();
    await transfer.pick();
    await transfer.assert.hasStatus("Completed");
    await receipt.assert.hasStatus("Put Away");
  });

  test("a put away with no To storage unit stays a draft until one is chosen", async ({
    ui,
    carbon
  }) => {
    // No default storage unit to put it away to.
    const part = await carbon.part.create({ defaultStorageUnitId: undefined });
    const receipt = await receiveInspected(carbon, 3, part);
    await receipt.post();
    await (await receipt.inspect()).acceptPart(2);

    const transfer = await receipt.putAway();
    await transfer.assert.hasStatus("Draft");
    await transfer.release();
    await ui.sees("Choose the To storage unit of every Put Away line first.");
    await transfer.assert.hasStatus("Draft");

    // It moves what the receipt holds: only where to can change.
    await transfer.editLine(part, { quantity: 1 });
    await ui.sees(
      "A Put Away line moves what the receipt holds. Only its To storage unit can change."
    );
    await transfer.editLine(part, {
      toStorageUnitId: await carbon.setup.storageUnit()
    });
    await transfer.release();
    await transfer.pick();
    await transfer.assert.hasStatus("Completed");
    await receipt.assert.hasStatus("Put Away");
  });

  test("a receipt is voided with its put away, until the put away is picked", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const unpicked = await receiveInspected(carbon, 2, part, true);
    await unpicked.post();
    const passed = await unpicked.inspect();
    await passed.measure([[10, 10]]);
    await passed.accept();
    await unpicked.putAway();
    await unpicked.void();
    await unpicked.assert.hasStatus("Voided");

    const picked = await receiveInspected(carbon, 2, part, true);
    await picked.post();
    const inspection = await picked.inspect();
    await inspection.measure([[10, 10]]);
    await inspection.accept();
    const transfer = await picked.putAway();
    await transfer.pickPart(part, 1);
    await picked.assert.cannotVoid(
      /^Cannot void: Put Away ST\d+ has picked stock\. Unpick it first\.$/
    );
  });

  test("an issue holding a lot accepted in part takes no other lot", async ({
    ui,
    carbon
  }) => {
    const partial = await receiveInspected(carbon, 5);
    await partial.post();
    const issue = await (await partial.inspect()).acceptPart(4);
    const other = await receiveInspected(carbon, 2);
    await other.post();
    const otherLot = await other.inspect();

    await issue.associate(otherLot);

    await ui.sees(
      `A Partial inspection lot must be the only lot on its NCR. Lot ${otherLot.readableId} cannot join this NCR.`
    );
  });

  test("splitting part of a rejected lot off its issue line makes a lot of its own", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ itemTrackingType: "Batch" });
    const batch = unique("LOT");
    const receipt = await receiveInspected(carbon, 8, part);
    await receipt.enterBatch(part, batch);
    await receipt.post();
    const issue = await (await receipt.inspect()).reject();

    await issue.splitLine(3);

    await part.assert.hasLots(batch, [
      { quantity: 5, status: "Rejected" },
      { quantity: 3, status: "Rejected" }
    ]);
  });
});

/** A draft receipt of `quantity` of a part inspected when it is received. */
async function receiveInspected(
  carbon: Carbon,
  quantity: number,
  part?: Awaited<ReturnType<Carbon["part"]["create"]>>,
  /** A characteristic measured on every sample, 10 give or take 1. */
  measured = false
) {
  const supplier = await carbon.approvedSupplier();
  const inspected = part ?? (await carbon.part.create());
  const plan = await carbon.inspectionPlan.create({ part: inspected });
  if (measured) await plan.addCharacteristic({ nominal: 10, tolerance: 1 });
  await inspected.requireReceiptInspection(plan);
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({
    part: inspected,
    purchaseQuantity: quantity,
    supplierUnitPrice: 9
  });
  await order.finalize();
  return order.receive();
}
