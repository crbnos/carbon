// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker, unique } from "@carbon/testing/helpers";
import { type Carbon, expect, test } from "../test.ts";

test.describe("production.material-issue", () => {
  test("a part issued in the MES with no storage unit of its own comes from the one that holds it", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const stocked = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });
    const { operation } = await releasedJob(carbon, 2, material, 1);

    await operation.issue(material, 1);

    await material.assert.holds(stocked, "9");
  });

  test("logging a unit complete takes only what was not issued by hand", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const stocked = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });
    const { operation } = await releasedJob(carbon, 2, material, 1);

    // The first unit's share, by hand: completing the unit takes no more.
    await operation.issue(material, 1);
    await operation.logCompleted(1);
    await material.assert.holds(stocked, "9");

    // The second unit's share was not issued: completing it takes it.
    await operation.logCompleted(1);
    await material.assert.holds(stocked, "8");
  });

  test("issuing part of a lot says how much of it remains", async ({
    page,
    ui,
    carbon
  }) => {
    const material = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound",
      defaultStorageUnitId: undefined
    });
    const shelf = (await carbon.storageUnit.create()).name;
    const batch = unique("LOT");
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 5.5
    });
    const { job, operation } = await releasedJob(carbon, 1, material, 2);
    // Brought to the operation first: 2 of the lot.
    await (await carbon.pickingList.create({ job })).pickLot(batch);

    await operation.start();
    // A slow pick can switch the dialog from Scan to Select while the
    // operator is typing. Hold the real response at that boundary.
    const pickedLots = (url: URL) =>
      url.pathname.replace(/\.data$/, "") === "/api/picked-allocation";
    const releasePick = Promise.withResolvers<void>();
    await page.route(pickedLots, async (route) => {
      await releasePick.promise;
      await route.continue();
    });
    const dialog = page.getByRole("dialog");
    const quantity = dialog.getByRole("textbox", { name: "Quantity 1" });
    try {
      await Promise.all([
        page.waitForRequest((request) => pickedLots(new URL(request.url()))),
        page
          .getByRole("button", { name: `Issue ${material.readableId}` })
          .click()
      ]);
      await expect(quantity).toBeDisabled();
    } finally {
      releasePick.resolve();
    }
    await expect(dialog.getByRole("tab", { name: "Select" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await ui.in("dialog").type("Quantity 1", 0.5);
    await ui.in("dialog").press("Issue");

    await ui.sees(`Issued 0.5 of ${batch} — 1.5 remains`);
    await material.assert.holds(shelf, batch, "3.5");
    await material.assert.hasLots(batch, [
      { quantity: 3.5, status: "Available" },
      { quantity: 1.5, status: "Available" },
      { quantity: 0.5, status: "Consumed" }
    ]);
  });

  test("marking an assembly step done takes its parts from stock once per unit, and moves to the next unit", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const stocked = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 2 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter(),
      operationType: "Assembly"
    });
    await job.addMaterial({
      part: material,
      quantity: 1,
      operation: operation.entered.description
    });
    await operation.addStep({
      name: faker.commerce.productAdjective(),
      image: pixel,
      parts: [material]
    });
    await job.release();

    await operation.markStepDone();
    await material.assert.holds(stocked, "9");

    // The view has moved to the next unit, whose step takes its own part.
    await operation.markStepDone();
    await material.assert.holds(stocked, "8");
  });

  test("a material whose own storage unit is short takes what that unit holds, then the rest from the fullest other", async ({
    carbon
  }) => {
    // Its own storage unit, the part's default, holds 1; another holds 10.
    const material = await carbon.part.create();
    const own = await carbon.setup.storageUnit();
    const other = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: own,
      quantity: 1
    });
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: other,
      quantity: 10
    });
    const { operation } = await releasedJob(carbon, 1, material, 3);

    await operation.logCompleted(1);

    await material.assert.holds(other, "8");
    await material.assert.hasStock(8);
  });

  test("an issue of a material whose own storage unit is empty comes from the unit that holds it", async ({
    carbon
  }) => {
    // Its own storage unit, the part's default, is empty; another holds 10.
    const material = await carbon.part.create();
    const other = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: other,
      quantity: 10
    });
    const { operation } = await releasedJob(carbon, 1, material, 1);

    await operation.issue(material, 1);

    await material.assert.holds(other, "9");
    await material.assert.hasStock(9);
  });

  test("an issue of a material comes first from the storage unit its bill of material names", async ({
    carbon
  }) => {
    // The bill of material names one unit; another holds more.
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const named = (await carbon.storageUnit.create()).name;
    const other = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: named,
      quantity: 3
    });
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: other,
      quantity: 10
    });
    const assembly = await carbon.part.create({ replenishmentSystem: "Make" });
    await assembly.addMaterial({
      part: material,
      quantity: 1,
      storageUnit: named
    });
    const job = await carbon.job.create({ part: assembly, quantity: 1 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await operation.issue(material, 1);

    await material.assert.holds(named, "2");
    await material.assert.holds(other, "10");
  });
});

/** A released job of `quantity`, with one operation that takes
 *  `perUnit` of `material` for each unit made. */
async function releasedJob(
  carbon: Carbon,
  quantity: number,
  material: { readableId: string },
  perUnit: number
) {
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity });
  const operation = await carbon.operation.create({
    job,
    workCenter: await carbon.setup.workCenter()
  });
  await job.addMaterial({
    part: material,
    quantity: perUnit,
    operation: operation.entered.description
  });
  await job.release();
  return { job, operation };
}

/** A 1 × 1 PNG: the smallest picture a browser draws. */
const pixel = {
  name: "step.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
};
