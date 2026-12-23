// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Carbon } from "../test.ts";
import { test } from "../test.ts";

/** A released job whose picking list has two lines, one of them picked. */
async function halfPickedList(carbon: Carbon) {
  const supplier = await carbon.approvedSupplier();
  const board = await carbon.part.create({ unitCost: 4.5 });
  const screw = await carbon.part.create({ unitCost: 4.5 });
  // Something to pick: an invoice with no order receives its parts.
  const invoice = await carbon.purchaseInvoice.create({ supplier });
  await invoice.addLine({ part: board, quantity: 10, supplierUnitPrice: 4.5 });
  await invoice.addLine({ part: screw, quantity: 10, supplierUnitPrice: 4.5 });
  await invoice.post();
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 5 });
  await carbon.operation.create({
    job,
    workCenter: await carbon.setup.workCenter()
  });
  await job.addMaterial({ part: board, quantity: 1 });
  await job.addMaterial({ part: screw, quantity: 2 });
  await job.release();
  const list = await carbon.pickingList.create({ job });
  await list.pick();
  await list.assert.hasStatus("In Progress");
  return { list, parts: [board, screw] };
}

test.describe("inventory.picking-policy", () => {
  // Each puts back the company's setting it changed.
  test("pre-selecting material without a picking list stays as it was set", async ({
    carbon
  }) => {
    await carbon.settings.preselectMaterial(true);
    await carbon.settings.assert.preselectsMaterial(true);

    await carbon.settings.preselectMaterial(false);
    await carbon.settings.assert.preselectsMaterial(false);
  });

  test("an incomplete pick is refused in the MES when the company blocks it, and finishes Partial when it only warns", async ({
    carbon
  }) => {
    const { list, parts } = await halfPickedList(carbon);

    await carbon.settings.finishIncompletePicks("Block with an error");
    await carbon.settings.assert.hasInventoryChoices({
      finishIncompletePicks: "Block with an error"
    });
    // Either line may be the one still unpicked.
    await list.assert.cannotFinishInMes(
      parts.map((part) => part.entered.name ?? "")
    );
    await list.assert.hasStatus("In Progress");

    await carbon.settings.finishIncompletePicks("Warn but allow");
    await carbon.settings.assert.hasInventoryChoices({
      finishIncompletePicks: "Warn but allow"
    });
    await list.finishInMes();
    await list.assert.hasStatus("Partial");
  });

  test("a pick beyond stock is refused in the ERP and the MES when the company blocks it, and goes through when it allows it", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const board = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part: board, quantity: 2, supplierUnitPrice: 4.5 });
    await invoice.post();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: board, quantity: 1 });
    await job.release();
    const list = await carbon.pickingList.create({ job });
    const name = board.entered.name ?? "";
    const pickRefusal = `Only 2 of ${board.readableId} is in stock to pick, and the pick needs 5. Correct the stock count, or mark the line Short.`;
    // Inside the Short dialog the advice is what may be entered.
    const shortRefusal = `Only 2 of ${board.readableId} is in stock to pick, and the pick needs 3. Enter at most 2, or correct the stock count first.`;

    await carbon.settings.blockPicksBeyondStock(true);
    await list.assert.cannotPick(pickRefusal);
    await list.assert.cannotMarkShort(3, shortRefusal);
    await list.assert.cannotPickInMes(name, pickRefusal);
    await list.assert.cannotMarkShortInMes(name, 3, shortRefusal);
    await list.assert.hasStatus("Draft");

    await carbon.settings.blockPicksBeyondStock(false);
    await list.pick();
    await list.assert.hasStatus("Completed");
  });
});
