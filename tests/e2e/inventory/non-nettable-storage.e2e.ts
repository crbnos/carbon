// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { kanbanForm } from "../records/inventory/kanban.ts";
import type { MethodPart } from "../records/items/method.ts";
import { type Carbon, test } from "../test.ts";

test.describe("inventory.non-nettable-storage", () => {
  test("a storage unit is non-nettable through its storage type, and through its parent", async ({
    carbon
  }) => {
    const quarantine = await carbon.storageType.create({ nonNettable: true });
    const hold = await carbon.storageUnit.create({
      storageType: quarantine.name
    });
    const shelf = await carbon.storageUnit.create({ parent: hold.name });

    await hold.assert.isNonNettable(
      `Already non-nettable through its storage type ${quarantine.name}`
    );
    await shelf.assert.isNonNettable(
      `Already non-nettable through its parent ${hold.name}`
    );
  });

  test("stock in non-nettable storage is on hand but not planned against", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const hold = await carbon.storageUnit.create({ nonNettable: true });
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: await carbon.setup.storageUnit(),
      quantity: 3
    });
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: hold.name,
      quantity: 5
    });

    // Something to plan: more of it on order.
    const order = await carbon.purchaseOrder.create({
      supplier: await carbon.approvedSupplier()
    });
    await order.addLine({ part, purchaseQuantity: 4, supplierUnitPrice: 9 });
    await order.finalize();

    await part.assert.hasStock(8);
    await part.assert.leavesOutOfPlanning(5);
  });

  test("a kanban cannot replenish into a non-nettable storage unit", async ({
    page,
    ui,
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const hold = await carbon.storageUnit.create({ nonNettable: true });
    const refusal = `${hold.name} is non-nettable. A kanban cannot replenish into or from a non-nettable storage unit.`;

    await page.goto("/x/inventory/kanbans/new");
    await ui.save(kanbanForm, {
      replenishmentSystem: "Make",
      itemId: part.readableId,
      storageUnitId: hold.name,
      quantity: 5
    });
    await ui.sees(refusal);

    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Make",
      storageUnitId: await carbon.setup.storageUnit(),
      quantity: 5
    });
    await kanban.edit({ storageUnitId: hold.name });
    await ui.sees(refusal);
  });

  test("a storage units CSV makes a unit non-nettable, and a blank cell leaves it so", async ({
    carbon
  }) => {
    const unitRow = () => ({
      id: unique("SU").replace(" ", "-"),
      name: unique("Bin"),
      location: "Headquarters"
    });
    const [row, other] = [unitRow(), unitRow()];

    const { unit } = await carbon.storageUnitImport.create(
      { ...row, nonNettable: "yes" },
      other
    );
    await unit.assert.shows({ nonNettable: true });

    await carbon.storageUnitImport.create(row, other);
    await unit.assert.shows({ nonNettable: true });
  });

  test("a picking list never picks from non-nettable storage, even where most of the stock is", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const shelf = (await carbon.storageUnit.create()).name;
    const hold = (await carbon.storageUnit.create({ nonNettable: true })).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 3
    });
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: hold,
      quantity: 10
    });
    const job = await jobTaking(carbon, material, 2);

    const list = await carbon.pickingList.create({ job });

    await list.assert.picksFrom(shelf);
  });

  test("a lot held in non-nettable storage is picked once a transfer moves it out", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      itemTrackingType: "Batch",
      defaultStorageUnitId: undefined
    });
    const shelf = (await carbon.storageUnit.create()).name;
    const hold = (await carbon.storageUnit.create({ nonNettable: true })).name;
    const batch = unique("LOT");
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: hold,
      readableId: batch,
      quantity: 5
    });
    const job = await jobTaking(carbon, material, 2);
    const list = await carbon.pickingList.create({ job });
    await list.assert.offersNoLot();

    // Released from the hold: the transfer may take from it.
    await material.moveStock({ from: hold, to: shelf, quantity: 5 });

    await list.pickLot(batch);
    await material.assert.holds(shelf, batch, "3");
  });
});

/** A released job that takes `quantity` of `material`, and an untracked part
 *  with no stock, so its picking list stays open. */
async function jobTaking(
  carbon: Carbon,
  material: MethodPart,
  quantity: number
) {
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 1 });
  await carbon.operation.create({
    job,
    workCenter: await carbon.setup.workCenter()
  });
  await job.addMaterial({ part: material, quantity });
  await job.addMaterial({ part: await carbon.part.create(), quantity: 1 });
  await job.release();
  return job;
}
