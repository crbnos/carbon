// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { test } from "../test.ts";

// The printed receipt labels pair each serial with its tracked entity's traveler.
async function travelerIds(page: Page, receiptId: string, serials: string[]) {
  const labels = await page.request.get(
    new URL(
      `/file/receipt/${receiptId}/labels.zpl?labelSize=label2x1`,
      page.url()
    ).href
  );
  expect(labels.ok()).toBe(true);
  const units = (await labels.text()).split("^XA").filter(Boolean);
  expect(units).toHaveLength(serials.length);
  return serials.map((serial) => {
    const label = units.find((unit) => unit.includes(`${serial}^FS`));
    const id = label?.match(/\/x\/traveler\/([^^]+)\^FS/)?.[1];
    if (!id) throw new Error(`Missing traveler on the label for ${serial}`);
    return id;
  });
}

test("both serials keep their identities and individual expiration dates through a manual edit and posting", async ({
  carbon,
  page
}) => {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Serial" });
  await part.expiresAsReceived();
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity: 3, supplierUnitPrice: 9 });
  await order.finalize();
  const receipt = await order.receive();
  const serials = [unique("SN"), unique("SN")];
  await receipt.importSerials(
    [
      "Part Number,Serial Number,Expiration Date",
      `${part.readableId},${serials[0]},2027-01-31`,
      `${part.readableId},${serials[1]},2027-06-30`
    ].join("\n")
  );
  const originalIds = await travelerIds(page, receipt.id, serials);
  expect(new Set(originalIds).size).toBe(2);

  await page.reload();
  const { ui } = carbon;
  const quantity = page.getByLabel(`Received quantity for ${part.readableId}`);
  await expect(quantity).toHaveValue("2");
  const boxes = page.getByPlaceholder(/^Serial \d+$/);
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(0)).toHaveValue(serials[0]!);
  await expect(boxes.nth(1)).toHaveValue(serials[1]!);
  const date = (i: number) =>
    `Expiration date of serial ${i} for ${part.readableId}`;
  const firstDate = page.getByRole("button", { name: date(1), exact: true });
  const secondDate = page.getByRole("button", { name: date(2), exact: true });
  await expect(firstDate).toContainText("Jan 31, 2027");
  await expect(secondDate).toContainText("Jun 30, 2027");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/receipt/lines/tracking")
  );
  await firstDate.click();
  await ui.type(date(1), "2028-02-29");
  await page.keyboard.press("Tab");
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(firstDate).toContainText("Feb 29, 2028");
  await expect(secondDate).toContainText("Jun 30, 2027");

  await receipt.post();
  await ui.status().sees("Posted");
  await expect(
    page.getByRole("button", { name: "Import serial numbers" })
  ).toHaveCount(0);
  await expect(firstDate).toContainText("Feb 29, 2028");
  await expect(secondDate).toContainText("Jun 30, 2027");
  expect(await travelerIds(page, receipt.id, serials)).toEqual(originalIds);
});
