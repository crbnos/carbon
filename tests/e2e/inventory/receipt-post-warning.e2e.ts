// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createUi } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { type Carbon, expect, test } from "../test.ts";

async function setReceived(page: Page, partNumber: string, quantity: number) {
  const input = page.getByLabel(`Received quantity for ${partNumber}`);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.replace(/\.data$/, "") ===
        "/x/receipt/lines/update"
  );
  await input.fill(String(quantity));
  await input.press("Tab");
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(input).toHaveValue(String(quantity));
}

async function openOverReceiptWarning(carbon: Carbon) {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Inventory" });
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity: 1, supplierUnitPrice: 9 });
  await order.finalize();
  const receipt = await order.receive();
  await carbon.app.goto(`/x/receipt/${receipt.id}/details`);
  await setReceived(carbon.page, part.readableId, 2);
  await carbon.ui.action("receipt.post").tap();
  await carbon.ui.dialog("receipt.post").submit();
  const warning = carbon.page.getByRole("dialog", { name: "Rule Violation" });
  await expect(
    warning.getByText("Over Receipt", { exact: true })
  ).toBeVisible();
  await expect(warning).toContainText(
    "receiving 2 would bring the total received to 2 of 1 ordered"
  );
  return {
    part,
    receipt,
    warning,
    confirm: warning.getByRole("button", { name: "Acknowledge & continue" })
  };
}

test("confirming the over-receipt warning posts the two reviewed units once", async ({
  carbon
}) => {
  const { part, receipt, warning, confirm } =
    await openOverReceiptWarning(carbon);
  await confirm.click();
  await expect(warning).toBeHidden();
  await receipt.assert.hasStatus("Posted");
  await part.assert.hasStock(2);
});

test("a quantity edited during confirmation requires a fresh warning before the receipt posts", async ({
  carbon,
  page
}) => {
  const { part, receipt, warning, confirm } =
    await openOverReceiptWarning(carbon);
  const other = await page.context().newPage();
  const otherUi = createUi(other);
  await other.goto(
    new URL(`/x/receipt/${receipt.id}/details`, page.url()).href
  );

  // Hold the first acknowledgement before it reaches the server. Release the
  // original request after the second receiver's real edit has persisted.
  const postPath = `/x/receipt/${receipt.id}/post`;
  const isPostUrl = (url: URL) =>
    url.pathname.replace(/\.data$/, "") === postPath;
  const resume = Promise.withResolvers<void>();
  await page.route(
    isPostUrl,
    async (route) => {
      await resume.promise;
      await route.continue();
    },
    { times: 1 }
  );
  const submitted = () =>
    page.waitForRequest(
      (request) =>
        request.method() === "POST" && isPostUrl(new URL(request.url()))
    );
  let oldToken: string;
  try {
    const [old] = await Promise.all([submitted(), confirm.click()]);
    const form = old.postDataJSON();
    expect(form.acknowledged).toBe("true");
    expect(form.acknowledgement).toEqual(expect.stringMatching(/\S/));
    oldToken = form.acknowledgement;
    await setReceived(other, part.readableId, 3);
  } finally {
    resume.resolve();
  }
  await expect(warning).toContainText(
    "receiving 3 would bring the total received to 3 of 1 ordered"
  );
  await other.reload();
  await otherUi.status().sees("Draft");
  await expect(
    other.getByLabel(`Received quantity for ${part.readableId}`)
  ).toHaveValue("3");
  await other.goto(new URL(`/x/part/${part.id}/inventory`, page.url()).href);
  await otherUi.in("group", "Quantity on Hand").sees("0");
  await other.close();

  const [fresh] = await Promise.all([submitted(), confirm.click()]);
  const form = fresh.postDataJSON();
  expect(form.acknowledged).toBe("true");
  expect(form.acknowledgement).toEqual(expect.stringMatching(/\S/));
  expect(form.acknowledgement).not.toBe(oldToken);
  await expect(warning).toBeHidden();
  await receipt.assert.hasStatus("Posted");
  await part.assert.hasStock(3);
});
