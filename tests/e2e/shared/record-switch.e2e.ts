// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type App, createApp, type Ui, unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

/** Gives the record on the tax page at `path` a tax ID of its own. */
async function setTaxId(app: App, ui: Ui, path: string) {
  const taxId = unique("TAX").replace(" ", "-");
  await app.goto(path);
  await ui.type("Tax ID", taxId);
  await ui.press("Save", { saves: true });
  return taxId;
}

// React Router keeps a page mounted when only its record changes: a form
// seeded once from the record would go on showing the one before
// (RecordOutlet remounts it). Each test opens one record's page and follows
// a link to the same page of another, whose own values must show.
test.describe("shared.record-switch", () => {
  test("a customer's tax page reached from another customer's shows only its own", async ({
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
    await setTaxId(app, ui, `/x/customer/${first.id}/tax`);
    const taxId = await setTaxId(app, ui, `/x/customer/${second.id}/tax`);
    await app.goto(`/x/customer/${first.id}/tax`);

    await app.follow(`/x/customer/${second.id}/tax`);

    await ui.shows({ taxId });
  });

  test("a supplier's tax page reached from another supplier's shows only its own", async ({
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
    await setTaxId(app, ui, `/x/supplier/${first.id}/tax`);
    const taxId = await setTaxId(app, ui, `/x/supplier/${second.id}/tax`);
    await app.goto(`/x/supplier/${first.id}/tax`);

    await app.follow(`/x/supplier/${second.id}/tax`);

    await ui.shows({ taxId });
  });
});
