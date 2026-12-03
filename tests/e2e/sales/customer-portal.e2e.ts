// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.customer-portal", () => {
  // The link is all a customer needs: no sign-in, and only the orders the
  // company has committed to, each due on the day it promised.
  test("a customer's portal link shows their confirmed orders to anyone, and no draft", async ({
    carbon,
    browser
  }) => {
    const customer = await carbon.customer.create();
    const [confirmedPart, draftPart] = [
      await carbon.part.create(),
      await carbon.part.create()
    ];
    const confirmed = await carbon.salesOrder.create({ customer });
    const line = await confirmed.addLine({
      part: confirmedPart,
      saleQuantity: 4,
      unitPrice: 9
    });
    await confirmed.confirm();
    const draft = await carbon.salesOrder.create({ customer });
    await draft.addLine({ part: draftPart, saleQuantity: 2, unitPrice: 5 });

    const portal = await carbon.customerPortal.create({ customer });
    await portal.assert.expiresOn(portal.entered.expiresOn ?? "");

    // Someone with the link and no account at all.
    const visitor = await browser.newContext({ locale: "en-US" });
    try {
      const page = await visitor.newPage();
      const response = await page.goto(portal.link);
      expect(response?.status()).toBe(200);
      const row = page
        .getByRole("row")
        .filter({ hasText: confirmedPart.readableId });
      // Due on the line's promised date; no job builds it, so nothing is
      // reported complete.
      await expect(row).toContainText(
        formatDate(line.entered.promisedDate ?? "")
      );
      await expect(
        row.getByRole("cell", { name: "-", exact: true })
      ).toHaveCount(1);
      await expect(page.getByText(draftPart.readableId)).toHaveCount(0);
    } finally {
      await visitor.close();
    }
  });

  test("a portal link cannot expire today", async ({ carbon }) => {
    const customer = await carbon.customer.create();

    await expect(
      carbon.customerPortal.create({ customer, expiresOn: inDays(0) })
    ).rejects.toThrow(/Choose a day after today/);
  });
});
