// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import {
  newUnitOfMeasure,
  unitCode
} from "../records/items/unit-of-measure.ts";
import { test } from "../test.ts";

test.describe("items.unitOfMeasure", () => {
  test("a new unit of measure is listed", async ({ ui, carbon }) => {
    const unit = await carbon.unitOfMeasure.create();

    // The list shows a window of its rows: find the new one as a person would.
    await ui.type("Search", unit.name);
    await ui.sees(unit.name, unit.code);
  });

  test("a second unit with a code already taken is refused, and says why", async ({
    page,
    ui,
    carbon
  }) => {
    const first = await carbon.unitOfMeasure.create();

    await page.goto("/x/items/uom/new");
    await ui.save(newUnitOfMeasure, { code: first.code, name: unique("Unit") });

    await ui.sees(
      "Another unit of measure has this name or code. If it is turned off, turn it on in the list instead."
    );
  });

  test("a unit given a new code keeps it", async ({ page, ui, carbon }) => {
    const unit = await carbon.unitOfMeasure.create();
    const code = unitCode();

    await ui.type("Search", unit.name);
    await ui.named(unit.name).click();
    await ui.save(newUnitOfMeasure, { code });

    await page.goto("/x/items/uom");
    await ui.type("Search", unit.name);
    await ui.sees(unit.name, code);
  });
});
