// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { newPart } from "../records/items/part.ts";
import { test } from "../test.ts";

test.describe("items.part", { session: "user" }, () => {
  test("a new part is saved as entered", async ({ carbon }) => {
    const part = await carbon.part.create();

    await part.assert.matches(part.entered);
  });

  test("a new part keeps its unit of measure and unit cost", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      replenishmentSystem: "Buy",
      unitOfMeasureCode: "Box",
      unitCost: 4.5
    });

    await part.assert.matches({
      replenishmentSystem: "Buy",
      unitOfMeasureCode: "Box",
      unitCost: 4.5
    });
  });

  test("the costing form changes what the part costs", async ({ carbon }) => {
    const part = await carbon.part.create({ unitCost: 4.5 });

    await part.setCost({ unitCost: 7.25, costingMethod: "FIFO" });

    await part.assert.matches({ unitCost: 7.25, costingMethod: "FIFO" });
  });

  test("a second part with the same ID is not saved", async ({
    app,
    ui,
    carbon
  }) => {
    const first = await carbon.part.create({ name: "Original" });

    await app.open("/x/part/new");
    await ui.save(newPart, { id: first.readableId, name: "Duplicate" });

    // The form stays open with the refusal, and nothing else was made.
    const refused = await ui.recordId("part").catch((error: Error) => error);
    expect(String(refused)).toContain("no part was made");
    await first.assert.matches({ name: "Original" });
  });
});
