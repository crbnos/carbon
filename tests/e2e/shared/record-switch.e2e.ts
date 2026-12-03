// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp, expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("shared.record-switch", () => {
  // React Router keeps a page mounted when only its record changes: a form
  // seeded once from the record would go on showing the one before.
  test("a customer's page reached from another customer's shows only its own", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const [first, second] = [
      await carbon.customer.create(),
      await carbon.customer.create()
    ];
    await app.goto(`/x/customer/${first.id}/details`);

    await app.follow(`/x/customer/${second.id}/details`);

    await ui.form("customer").shows(second.entered.customer);
  });

  test("a supplier's page reached from another supplier's shows only its own", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const [first, second] = [
      await carbon.supplier.create(),
      await carbon.supplier.create()
    ];
    await app.goto(`/x/supplier/${first.id}/details`);

    await app.follow(`/x/supplier/${second.id}/details`);

    await ui.form("supplier").shows(second.entered.supplier);
  });

  test("a part's page reached from another part's shows only its own", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const [first, second] = [
      await carbon.part.create(),
      await carbon.part.create()
    ];
    await app.goto(`/x/part/${first.id}/details`);

    await app.follow(`/x/part/${second.id}/details`);

    await ui.properties().sees(second.entered.name, second.entered.description);
    await expect(page.getByText(first.entered.name ?? "")).toHaveCount(0);
  });
});
