// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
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
});
