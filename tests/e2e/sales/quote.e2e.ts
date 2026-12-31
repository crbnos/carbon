// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("sales.quote", () => {
  test("Back from Confirm Details keeps the chosen quantity or adjustment until cleared", async ({
    carbon,
    page,
    ui
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const quote = await carbon.quote.create({ customer });
    await quote.addLine({ part, unitPrice: 9, leadTime: 14 });
    await quote.finalize();
    await quote.assert.hasStatus("Sent");

    await ui.press("Won");
    await ui.press("Skip");
    await ui.press("1");
    await ui.press("Next");
    await ui.in("dialog").sees(part.readableId);
    await ui.press("Back");
    const drawer = page.getByRole("dialog");
    const one = drawer.getByRole("radio", { name: "1", exact: true });
    await expect(one).toBeChecked();

    // An adjustment can have the same quantity as a quoted price.
    await ui.press("Add Adjustment");
    await ui.type("Custom unit price", 12);
    await ui.press("Next");
    await ui.press("Back");
    await expect(
      drawer.getByRole("radio", { name: "Custom pricing" })
    ).toBeChecked();
    await expect(one).not.toBeChecked();
    await expect(drawer.getByLabel("Custom unit price")).toHaveValue(/12/);

    await ui.press("Clear selection");
    await expect(ui.named("Next")).toBeDisabled();
    await ui.press("1");
    await ui.press("Back");
    await ui.press("Next");
    await expect(one).toBeChecked();
  });

  test("a quote the customer accepts becomes a sales order at its price", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const quote = await carbon.quote.create({ customer });
    await quote.assert.matchesEntered();
    await quote.addLine({ part, unitPrice: 9, leadTime: 14 });
    await quote.assert.hasStatus("Draft");

    await quote.finalize();
    await quote.assert.hasStatus("Sent");

    const order = await quote.win({ poNumber: "PO-1001" });
    await quote.assert.hasStatus("Ordered");
    await order.assert.matchesEntered();
    await order.assert.hasLine({
      part,
      entered: { saleQuantity: 1, unitPrice: 9 }
    });
  });
});
