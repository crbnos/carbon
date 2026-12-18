// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { reopenFromThisSite, scanWithCamera } from "../camera.ts";
import { test } from "../test.ts";

test.describe("inventory.kanban", () => {
  test("a transfer kanban moves stock between two different storage units, in whole quantities", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();

    const sameUnit = carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: shelf,
      quantity: 5
    });
    await expect(sameUnit).rejects.toThrow(
      "From and to storage units must be different"
    );

    const other = (await carbon.storageUnit.create()).name;
    const partOfOne = carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: other,
      quantity: 2.5
    });
    await expect(partOfOne).rejects.toThrow("Quantity must be a whole number");
  });

  test("scanning a transfer kanban releases a transfer of one quantity to its To storage unit", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5
    });

    const transfer = await kanban.scan();

    await transfer.assert.hasStatus("Released");
    await transfer.assert.shows(
      "Kanban",
      new RegExp(
        `^Kanban replenishment — ${part.readableId}, ${shelf} → ${lineside}, 5 EA\\. Signal: scan by .+\\.$`
      )
    );
  });

  test("a kanban card scanned with a phone's camera replenishes once the person confirms", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5
    });

    // A camera app opens the link from another site: nothing is replenished
    // until Replenish, so another site cannot order stock by linking here.
    await scanWithCamera(
      carbon.page,
      new URL(await kanban.cardLink(), carbon.page.url()).href
    );
    await reopenFromThisSite(carbon.page);
    const transfer = await kanban.confirmScan();

    await transfer.assert.hasStatus("Released");
  });

  test("a transfer kanban refills its To storage unit whenever it falls below the level", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    const shelf = await carbon.setup.storageUnit();
    const lineside = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 150
    });

    // Nothing is in the To unit, below the level of 3: one transfer of 5.
    const kanban = await carbon.kanban.create({
      part,
      replenishmentSystem: "Transfer",
      fromStorageUnitId: shelf,
      storageUnitId: lineside,
      quantity: 5,
      replenishmentLevel: 3
    });
    await kanban.assert.hasProjected(5);

    // 13 is not below a level of 10: no transfer.
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: lineside,
      quantity: 8
    });
    await kanban.edit({ replenishmentLevel: 10 });
    await kanban.assert.hasProjected(13);

    // 9 is below 10: one more transfer of 5.
    await part.adjustInventory({
      adjustment: "Negative Adjustment",
      storageUnitId: lineside,
      quantity: 4
    });
    await kanban.assert.hasProjected(14);
  });
});
