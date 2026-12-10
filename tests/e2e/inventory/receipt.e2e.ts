// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { test } from "../test.ts";

/** A supplier's serial file: a header row, then one row per unit. */
const csvOf = (header: string, rows: string[][]) =>
  [header, ...rows.map((row) => row.join(","))].join("\n");

/** Counts what the page asks the header-mapping AI: a receipt's columns are
 *  matched in the browser, so a supplier file never reaches it. */
function countHeaderMappingRequests(page: Page) {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (/\/ai\/csv\//.test(request.url())) seen.push(request.url());
  });
  return seen;
}

/** The serial and expiration date the open receipt shows in box `position`. */
async function expectBox(
  page: Page,
  part: { readableId: string },
  position: number,
  serial: string,
  expires?: RegExp
) {
  await expect(
    page.getByLabel(`Serial number ${position} for ${part.readableId}`, {
      exact: true
    })
  ).toHaveValue(serial);
  if (expires) {
    await expect(
      page.getByRole("button", {
        name: `Expiration date of serial ${position} for ${part.readableId}`,
        exact: true
      })
    ).toHaveText(expires);
  }
}

test.describe("inventory.receipt", () => {
  test("a receipt of serial parts posts once every unit has its number", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();
    const [first, second] = [unique("SN"), unique("SN")];

    await receipt.enterSerials(part, [first]);
    await receipt.assert.cannotPost("Serial numbers are missing");

    await receipt.enterSerials(part, [first, second]);
    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await part.assert.hasStock(2);
  });

  test("a supplier's serial file fills the open receipt in place, and the receipt posts", async ({
    carbon,
    page
  }) => {
    const headerMapping = countHeaderMappingRequests(page);
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    await part.expiresAsReceived();
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 3, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();
    const [cancelled, replaced, kept] = [
      unique("SN"),
      unique("SN"),
      unique("SN")
    ];

    // Cancel writes nothing.
    await receipt.chooseSerialFile(
      csvOf("Part Number,Serial Number,Expiration Date", [
        [part.readableId, cancelled, "2027-01-31"]
      ])
    );
    await carbon.ui.in("dialog").press("Cancel");
    await expectBox(page, part, 1, "");

    // A replaced file: only the second one's serial and columns count. Its
    // headers are a supplier's own, and one column is chosen by hand.
    await receipt.chooseSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, replaced]])
    );
    await carbon.ui.in("dialog").press("Replace file");
    await receipt.attachSerialFile(
      csvOf("Mfr Part,S/N,Use By,Supplier Lot", [
        [part.readableId, `00${kept}`, "2027-06-30", "L-1"]
      ]),
      "supplier.csv"
    );
    await carbon.ui.in("dialog").choose("Part Number", "Mfr Part");
    await carbon.ui.in("dialog").press("Preview", { saves: true });
    await carbon.ui.in("dialog").sees("1 to receive", "2 will stay open");
    await carbon.ui.in("dialog").press("Apply to draft", { saves: true });
    await carbon.ui.sees("Serial numbers applied to the receipt.");

    // Before anything navigates: the inputs on the page hold what Apply wrote.
    await expect(
      page.getByLabel(`Received quantity for ${part.readableId}`)
    ).toHaveValue("1");
    await expectBox(page, part, 1, `00${kept}`, /Jun 30, 2027/);

    await page.reload();
    await expectBox(page, part, 1, `00${kept}`, /Jun 30, 2027/);
    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await part.assert.hasStock(1);
    expect(headerMapping).toEqual([]);
  });

  test("a file picked after cancelling wins over the cancelled one's upload, even when that finishes last", async ({
    carbon,
    page
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();
    const [first, second] = [unique("SN"), unique("SN")];

    // The first file's stored copy is held until the second is in. While a
    // file uploads the wizard takes no other, so the second comes after a
    // Cancel and a new wizard.
    const held = Promise.withResolvers<void>();
    let uploads = 0;
    await page.route("**/storage/v1/object/**", async (route) => {
      uploads += 1;
      if (uploads === 1) await held.promise;
      await route.continue();
    });
    await receipt.chooseSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, first]]),
      "first.csv"
    );
    await carbon.ui.in("dialog").press("Cancel");
    await carbon.ui.press("Import serial numbers");
    await receipt.attachSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, second]]),
      "second.csv"
    );
    await carbon.ui.in("dialog").sees("second.csv (1 row)");
    held.resolve();

    await receipt.applySerialFile();
    await expectBox(page, part, 1, second);
    await expect(
      page.getByLabel(`Received quantity for ${part.readableId}`)
    ).toHaveValue("1");
    await page.unroute("**/storage/v1/object/**");
  });

  test("a 500-serial file onto a line already holding 600 reaches box 1,100 with each unit's date", async ({
    carbon,
    page
  }) => {
    test.setTimeout(600_000);
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    await part.expiresAsReceived();
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({
      part,
      purchaseQuantity: 1100,
      supplierUnitPrice: 1
    });
    await order.finalize();
    const receipt = await order.receive();
    const prefix = unique("SN").replace(" ", "-");
    // Leading zeroes are part of a serial; two dates alternate on one line.
    const serial = (n: number) => `${prefix}-${String(n).padStart(6, "0")}`;
    const date = (n: number) => (n % 2 ? "2027-01-31" : "2027-06-30");
    const rows = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, at) => {
        const n = from + at;
        return [part.readableId, serial(n), date(n)];
      });
    const header = "Item #,Serial No.,Expiry";

    await receipt.importSerials(csvOf(header, rows(1, 600)));
    await receipt.chooseSerialFile(csvOf(header, rows(601, 1100)));
    await carbon.ui.in("dialog").press("Preview", { saves: true });
    await carbon.ui
      .in("dialog")
      .sees("600 already entered + 500 new = 1100 to receive");
    await carbon.ui.in("dialog").press("Apply to draft", { saves: true });
    await carbon.ui.sees("Serial numbers applied to the receipt.");

    await expectBox(page, part, 1100, serial(1100), /Jun 30, 2027/);
    await expectBox(page, part, 1099, serial(1099), /Jan 31, 2027/);
    await page.reload();
    await expectBox(page, part, 1100, serial(1100), /Jun 30, 2027/);

    // One unit's own date changes; its neighbour keeps the other date. A
    // typed date saves a moment after the last keystroke: the person waits
    // for that save before reloading.
    const dateSaved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/lines/tracking")
    );
    await page
      .getByRole("button", {
        name: `Expiration date of serial 1099 for ${part.readableId}`,
        exact: true
      })
      .click();
    await carbon.ui.type(
      `Expiration date of serial 1099 for ${part.readableId}`,
      "2028-03-15"
    );
    await page.keyboard.press("Tab");
    expect((await dateSaved).ok()).toBe(true);
    await page.reload();
    await expectBox(page, part, 1099, serial(1099), /Mar 15, 2028/);
    await expectBox(page, part, 1100, serial(1100), /Jun 30, 2027/);

    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await part.assert.hasStock(1100);
  });

  test("opening stock of serial units still imports without an order", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    await part.importOpeningSerials("Headquarters", [
      unique("SN"),
      unique("SN")
    ]);
    await part.assert.hasStock(2);
  });
});
