// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test("a delayed supplier serial import stays open until a retry reads the draft, then the posted serial leads to its receipt and PO", async ({
  carbon,
  page
}) => {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Serial" });
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
  await order.finalize();
  const orderNumber = await carbon.ui.title();
  const receipt = await order.receive();
  const receiptNumber = await carbon.ui.title();
  const serial = unique("00SN");
  const box = page.getByLabel(`Serial number 1 for ${part.readableId}`, {
    exact: true
  });
  await receipt.chooseSerialFile(
    `Part Number,Serial Number\n${part.readableId},${serial}`
  );
  await carbon.ui.in("dialog").press("Preview", { saves: true });
  await carbon.ui.in("dialog").sees("1 to receive", "1 will stay open");
  await expect(box).toHaveValue("");

  // A response already read from the real loader arrives stale after Apply.
  // React Router must finish this first refresh before it delivers the action
  // result to the wizard. Holding that GET open would only test a busy Apply.
  const receiptUrl = new URL(page.url());
  const loaderPath = `${receiptUrl.pathname}.data`;
  const beforeApply = await page.request.get(
    new URL(loaderPath, receiptUrl).href
  );
  expect(beforeApply.ok()).toBe(true);
  const isReceiptRead = (url: URL) => url.pathname === loaderPath;
  const isImport = (url: URL) =>
    url.pathname.replace(/\.data$/, "") ===
    `/x/receipt/${receipt.id}/import-serials`;
  const applied = Promise.withResolvers<void>();
  const deliverApply = Promise.withResolvers<void>();
  const readAgain = Promise.withResolvers<void>();
  const deliverRead = Promise.withResolvers<void>();
  let applies = 0;
  // A realtime change can reload the receipt at any moment. Only a read that
  // starts after the button is pressed is the retry: an earlier one, held
  // open, keeps the button disabled and the press never lands.
  const retryLabel = "Read the receipt again";
  const retrying = () =>
    page.evaluate(() => document.documentElement.dataset.retry === "pressed");
  const navigations: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      navigations.push(request.url());
  });
  await page.route(isImport, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    applies++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    applied.resolve();
    await deliverApply.promise;
    await route.fulfill({ response });
  });
  await page.route(isReceiptRead, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (!(await retrying())) return route.fulfill({ response: beforeApply });
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    readAgain.resolve();
    await deliverRead.promise;
    await route.fulfill({ response });
  });

  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  try {
    await page.clock.install();
    await button("Apply to draft").click();
    await applied.promise;
    await expect(button("Cancel")).toBeDisabled();
    await button("Cancel").click({ force: true });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(button("Apply to draft")).toBeDisabled();
    await button("Apply to draft").click({ force: true });
    expect(applies).toBe(1);

    deliverApply.resolve();
    const warning = dialog.getByText("The serial numbers were applied", {
      exact: true
    });
    await expect(button(retryLabel)).toBeVisible();
    await expect(warning).toBeHidden();
    await page.clock.fastForward(15_000);
    await expect(warning).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(warning).toBeVisible();
    await expect(box).toHaveValue("");

    await page.evaluate((label) => {
      document.addEventListener(
        "click",
        (event) => {
          const pressed = (event.target as Element).closest("button");
          if (pressed?.textContent?.trim() === label)
            document.documentElement.dataset.retry = "pressed";
        },
        true
      );
    }, retryLabel);
    await button(retryLabel).click();
    await readAgain.promise;
    await expect(dialog).toBeVisible();
    deliverRead.resolve();
    await expect(dialog).toHaveCount(0);
    await expect(box).toHaveValue(serial);
    await expect(
      page.getByLabel(`Received quantity for ${part.readableId}`)
    ).toHaveValue("1");
    expect(applies).toBe(1);
    expect(navigations).toEqual([]);
  } finally {
    deliverApply.resolve();
    deliverRead.resolve();
    // Another loader read may already be in flight when the dialog closes.
    // Let its real response finish before disabling interception or reloading.
    await page.unrouteAll({ behavior: "wait" });
    await beforeApply.dispose();
  }

  await page.reload();
  await expect(box).toHaveValue(serial);
  await receipt.post();
  await receipt.assert.hasStatus("Posted");
  await part.assert.hasStock(1);

  await carbon.app.goto("/x/inventory/tracked-entities");
  await page.getByPlaceholder(/^Search(?: Tracked Entities)?$/).fill(serial);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("search") === serial
  );
  const row = page.getByRole("row").filter({
    has: page.getByText(serial, { exact: true })
  });
  await expect(row).toHaveCount(1);
  await row.getByRole("link").filter({ hasText: part.readableId }).click();
  const entity = page.getByRole("complementary");
  await expect(entity.getByText(serial, { exact: true })).toBeVisible();
  const receiptLink = entity.getByRole("link", {
    name: receiptNumber,
    exact: true
  });
  await expect(receiptLink).toHaveAttribute(
    "href",
    `/x/receipt/${receipt.id}/details`
  );
  await receiptLink.click();
  await expect(page).toHaveURL(
    (url) => url.pathname === `/x/receipt/${receipt.id}/details`
  );
  await expect(box).toHaveValue(serial);
  const orderLink = page.getByRole("link", { name: /Purchase Order/ }).filter({
    hasText: orderNumber
  });
  await expect(orderLink).toHaveAttribute(
    "href",
    `/x/purchase-order/${order.id}/details`
  );
  await orderLink.click();
  await expect(page).toHaveURL(
    (url) => url.pathname === `/x/purchase-order/${order.id}/details`
  );
  expect(await carbon.ui.title()).toBe(orderNumber);
});
