// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createUi, expect, unique } from "@carbon/testing/helpers";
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

test("disabling import refuses an earlier confirmation and keeps both staged units editable and postable", async ({
  carbon,
  page
}) => {
  const offUrl = process.env.CARBON_TEST_FLAGS_OFF_ERP_URL;
  if (!offUrl)
    throw new Error(
      "Run pnpm --filter @carbon/tests e2e:receipt-import-disable"
    );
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

  await receipt.chooseSerialFile(
    [
      "Part Number,Serial Number,Expiration Date",
      `${part.readableId},${unique("SN")},2027-08-31`
    ].join("\n")
  );
  const dialog = carbon.ui.in("dialog");
  await dialog.press("Preview", { saves: true });
  await dialog.sees("2 already entered + 1 new = 3 to receive");

  // The receiver still has the old, enabled tab open. Send its actual Apply
  // payload to the instance now serving the disabled rollout.
  const path = `/x/receipt/${receipt.id}/import-serials`;
  const refusal = Promise.withResolvers<unknown>();
  await page.route(
    (url) => url.pathname.replace(/\.data$/, "") === path,
    async (route) => {
      try {
        const request = route.request();
        const body = request.postDataBuffer();
        if (!body) throw new Error("Apply has no form");
        const response = await page.request.post(new URL(path, offUrl).href, {
          data: body,
          headers: { "content-type": request.headers()["content-type"]! }
        });
        refusal.resolve(await response.json());
      } catch (error) {
        refusal.reject(error);
      } finally {
        await route.abort();
      }
    },
    { times: 1 }
  );
  await page.getByRole("button", { name: "Apply to draft" }).click();
  expect(await refusal.promise).toMatchObject({
    data: null,
    error: {
      category: "forbidden",
      status: 403,
      message: "Importing serial numbers is turned off."
    }
  });

  await page.goto(new URL(`/x/receipt/${receipt.id}/details`, offUrl).href);
  const ui = createUi(page);
  const quantity = page.getByLabel(`Received quantity for ${part.readableId}`);
  await expect(quantity).toHaveValue("2");
  await expect(
    page.getByRole("button", { name: "Import serial numbers" })
  ).toHaveCount(0);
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

  await ui.action("receipt.post").tap();
  await ui.dialog("receipt.post").submit();
  await ui.status().sees("Posted");
  await expect(firstDate).toContainText("Feb 29, 2028");
  await expect(secondDate).toContainText("Jun 30, 2027");
  expect(await travelerIds(page, receipt.id, serials)).toEqual(originalIds);
});
