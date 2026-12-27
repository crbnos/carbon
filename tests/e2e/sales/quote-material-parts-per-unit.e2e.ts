// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getTestId } from "@carbon/testing";
import { expect } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { quoteMaterial } from "../records/sales/quote.ts";
import { test } from "../test.ts";

/** The box of a field of the open material's form: the quote line's form
 *  above it has a Quantity of its own. */
const materialField = (page: Page, name: string) =>
  page
    .getByTestId(getTestId("form", "quote.material"))
    .getByTestId(getTestId("field", name))
    .getByRole("textbox");

// 72 parts are cut from one sheet: each part takes 1 / 72 = 0.013888… of it,
// which the quote's Quantity shows to 5 decimals as 0.01389.
test.describe("sales.quote material parts per unit", () => {
  test("parts per unit makes a quote material's quantity read-only and derived", async ({
    carbon,
    page
  }) => {
    const customer = await carbon.customer.create();
    const assembly = await carbon.part.create({ replenishmentSystem: "Make" });
    const sheet = await carbon.part.create();
    const quote = await carbon.quote.create({ customer });
    const line = await quote.addMaterial({
      assembly,
      material: sheet,
      partsPerUnit: 72
    });

    await quote.openMaterial(line);
    const material = carbon.ui.form("quote.material");
    await material.shows({ partsPerUnit: 72, quantity: 0.01389 });
    await expect(materialField(page, "quantity")).not.toBeEditable();
    await carbon.ui.sees("72 per unit");
  });

  test("clearing parts per unit makes the quantity editable again", async ({
    carbon,
    page
  }) => {
    const customer = await carbon.customer.create();
    const assembly = await carbon.part.create({ replenishmentSystem: "Make" });
    const sheet = await carbon.part.create();
    const quote = await carbon.quote.create({ customer });
    const line = await quote.addMaterial({
      assembly,
      material: sheet,
      partsPerUnit: 72
    });

    await quote.openMaterial(line);
    const partsPerUnit = materialField(page, "partsPerUnit");
    await partsPerUnit.clear();
    await partsPerUnit.press("Tab");
    const quantity = materialField(page, "quantity");
    await expect(quantity).toBeEditable();
    // Clearing keeps the derived quantity, ready to edit.
    await carbon.ui.form("quote.material").shows({ quantity: 0.01389 });
    await carbon.ui.save(quoteMaterial, { quantity: 0.01389 });

    await quote.openMaterial(line);
    await carbon.ui
      .form("quote.material")
      .shows({ quantity: 0.01389, partsPerUnit: "" });
    await carbon.ui.lacks("72 per unit");
  });
});
