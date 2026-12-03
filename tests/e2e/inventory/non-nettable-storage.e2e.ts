// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { kanbanForm } from "../records/inventory/kanban.ts";
import { test } from "../test.ts";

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
});
