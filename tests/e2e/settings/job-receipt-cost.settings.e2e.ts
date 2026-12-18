// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test("enabling proportional costs puts 15 of 20 units in stock at their share of material issued up front", async ({
  carbon,
  page,
  ui
}) => {
  const label = "Allocate job costs proportionally";
  await carbon.app.goto("/x/settings/production");
  const proportional = ui.switch(label);
  await expect(proportional).not.toBeChecked();
  try {
    await ui.press(label, { saves: true });
    await page.reload();
    await expect(proportional).toBeChecked();

    const material = await carbon.part.create({ unitCost: 100 });
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: material.entered.defaultStorageUnitId,
      quantity: 20
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 20 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({
      part: material,
      quantity: 1,
      operation: operation.entered.description
    });
    await job.release();

    // All $2,000 of material is on the job before the first receipt.
    await operation.issue(material, 20);
    await operation.logCompleted(15);
    await material.assert.hasStock(0);
    // Reporting without a timer keeps the job Released and labor out of WIP.
    await job.assert.hasStatus("Released");
    await job.receiveFinishedUnits(15);
    await job.assert.hasStatus("Released");
    await part.assert.hasStock(15);
    // A full transfer would price these units at $133.33 each.
    await part.assert.matches({ unitCost: 100 });

    await job.complete(20);
    await job.assert.hasStatus("Completed");
    await part.assert.hasStock(20);
    await part.assert.matches({ unitCost: 100 });
  } finally {
    await carbon.app.goto("/x/settings/production");
    if (await proportional.isChecked()) {
      await ui.press(label, { saves: true });
    }
  }
  await page.reload();
  await expect(proportional).not.toBeChecked();
});
