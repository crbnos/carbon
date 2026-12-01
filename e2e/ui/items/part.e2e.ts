// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { newPart } from "../records/items/part.ts";
import { expect, test } from "../test.ts";

test.describe("items.part", { session: "user" }, () => {
  test("a new part is saved with its unit of measure and unit cost", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      name: "Bracket",
      replenishmentSystem: "Buy",
      unitOfMeasureCode: "Box",
      unitCost: 4.5
    });

    expect(await part.item()).toEqual({
      readableId: part.readableId,
      name: "Bracket",
      type: "Part",
      replenishmentSystem: "Buy",
      unitOfMeasureCode: "BX",
      active: true
    });
    expect(await part.cost()).toMatchObject({ unitCost: 4.5 });
  });

  test("a new part is saved as entered", async ({ carbon }) => {
    const part = await carbon.part.create();

    expect(await part.saved()).toEqual(part.entered);
  });

  test("the costing form changes what the part costs", async ({ carbon }) => {
    const part = await carbon.part.create({ unitCost: 4.5 });

    await part.setCost({ unitCost: 7.25, costingMethod: "FIFO" });

    expect(await part.cost()).toEqual({
      unitCost: 7.25,
      costingMethod: "FIFO"
    });
  });

  test("a second part with the same ID is not saved", async ({
    app,
    ui,
    carbon
  }) => {
    const first = await carbon.part.create({ name: "Original" });

    await app.open("/x/part/new");
    await ui.save(newPart, { id: first.readableId, name: "Duplicate" });

    expect(await first.itemsWithSameId()).toEqual([{ name: "Original" }]);
  });
});
