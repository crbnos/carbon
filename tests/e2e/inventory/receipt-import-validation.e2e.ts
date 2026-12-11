// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import { type Carbon, test } from "../test.ts";

async function serialReceipt(carbon: Carbon) {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Serial" });
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity: 3, supplierUnitPrice: 9 });
  await order.finalize();
  return { part, receipt: await order.receive() };
}

test("one invalid supplier row leaves the whole file unapplied and the scanned unit in place", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon);
  const scanned = unique("SN");
  await receipt.enterSerials(part, [scanned]);

  const otherPart = unique("Unordered");
  const otherSerial = unique("SN");
  await receipt.chooseSerialFile(
    [
      "Part Number,Serial Number",
      `${part.readableId},${unique("SN")}`,
      "",
      `${otherPart},${otherSerial}`
    ].join("\r\n")
  );
  const dialog = carbon.ui.in("dialog");
  await dialog.press("Preview", { saves: true });
  await dialog.sees("0 applied");
  const errorRow = page
    .getByRole("dialog")
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: otherSerial, exact: true })
    });
  await expect(errorRow.getByRole("cell")).toHaveText([
    "4",
    otherPart,
    otherSerial,
    `Part ${otherPart} is not on this receipt`
  ]);
  await expect(
    page.getByRole("button", { name: "Apply to draft" })
  ).toHaveCount(0);
  await dialog.press("Cancel");
  await page.reload();
  await expect(
    page.getByLabel(`Received quantity for ${part.readableId}`)
  ).toHaveValue("3");
  const boxes = page.getByPlaceholder(/^Serial \d+$/);
  await expect(boxes).toHaveCount(3);
  await expect(boxes.nth(0)).toHaveValue(scanned);
  await expect(boxes.nth(1)).toHaveValue("");
  await expect(boxes.nth(2)).toHaveValue("");
});

test("a unit scanned in another tab requires a fresh confirmation before the file can change the draft", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon);
  const fromFile = unique("SN");
  const scanned = unique("SN");
  await receipt.chooseSerialFile(
    `Part Number,Serial Number\n${part.readableId},${fromFile}`
  );
  const dialog = carbon.ui.in("dialog");
  await dialog.press("Preview", { saves: true });
  await dialog.sees("1 to receive", "2 will stay open");

  const scanner = await page.context().newPage();
  try {
    await scanner.goto(page.url());
    const boxes = scanner.getByPlaceholder(/^Serial \d+$/);
    const trackingSaved = scanner.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/receipt/lines/tracking")
    );
    await boxes.nth(0).fill(scanned);
    await boxes.nth(0).blur();
    expect((await trackingSaved).ok()).toBe(true);

    await dialog.press("Apply to draft", { saves: true });
    await dialog.sees(
      "The receipt changed",
      "1 already entered + 1 new = 2 to receive",
      "1 will stay open"
    );
    await scanner.reload();
    const quantity = scanner.getByLabel(
      `Received quantity for ${part.readableId}`
    );
    await expect(quantity).toHaveValue("3");
    await expect(boxes.nth(0)).toHaveValue(scanned);
    await expect(boxes.nth(1)).toHaveValue("");
    await expect(boxes.nth(2)).toHaveValue("");

    await dialog.press("Apply to draft", { saves: true });
    await carbon.ui.sees("Serial numbers applied to the receipt.");
    await scanner.reload();
    await expect(quantity).toHaveValue("2");
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).toHaveValue(scanned);
    await expect(boxes.nth(1)).toHaveValue(fromFile);
  } finally {
    await scanner.close();
  }
});
