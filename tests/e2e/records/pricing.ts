// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker, type Ui } from "@carbon/testing/helpers";

export interface Price {
  unitPrice: number;
  /** In days. */
  leadTime: number;
}

/** On a quote line's page: what one of it costs, and how long it takes. */
export async function priceOne(ui: Ui, { unitPrice, leadTime }: Price) {
  const cells = {
    "Lead time for quantity 1": leadTime,
    "Unit price for quantity 1": unitPrice,
    "Shipping cost for quantity 1": faker.number.int({ min: 5, max: 50 })
  };
  for (const [cell, value] of Object.entries(cells)) {
    // A cell is text until it is tapped.
    await ui.named(cell).click();
    await ui.type(cell, value);
  }
}
