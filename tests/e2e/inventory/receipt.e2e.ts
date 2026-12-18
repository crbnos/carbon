// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import type { Page, Request } from "@playwright/test";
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

/** The stored copy of an uploaded import file: a POST into the company's
 *  imports folder. */
const isImportUpload = (request: Request) =>
  request.method() === "POST" &&
  request.url().includes("/storage/v1/object/") &&
  request.url().includes("/imports/");

/** A save of a receipt line's serial number or properties: a plain POST,
 *  or a fetcher's (`.data`). */
const isTrackingSave = (request: Request) =>
  request.method() === "POST" &&
  /\/receipt\/lines\/tracking(\.data)?$/.test(new URL(request.url()).pathname);

/** What a tracking save sends: `serial` or `serialProperties`, from a
 *  multipart or a URL-encoded body. */
const trackingKind = (request: Request) => {
  const body = request.postData() ?? "";
  return (
    /name="trackingType"\r?\n\r?\n([^\r\n]*)/.exec(body)?.[1] ??
    new URLSearchParams(body).get("trackingType")
  );
};

/** Choose the file without waiting for the page to settle. The test holds
 * the open receipt's tracking save while the preview waits for it. */
async function importWhileSaving(
  page: Page,
  partNumber: string,
  serial: string
) {
  await page
    .getByRole("button", { name: "Import serial numbers", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose a CSV file" }).click();
  await (
    await chooser
  ).setFiles({
    name: "serials.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      csvOf("Part Number,Serial Number", [[partNumber, serial]])
    )
  });
  await expect(dialog.getByText("serials.csv (1 row)")).toBeVisible();
  await expect(
    dialog.getByRole("status").filter({ hasText: /Preparing preview/ })
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Replace file" })
  ).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
}

/** Every serial box's value on the open receipt, in position order. */
const shownSerials = (page: Page) =>
  page
    .getByPlaceholder(/^Serial \d+$/)
    .evaluateAll((boxes) =>
      boxes.map((box) => (box as HTMLInputElement).value)
    );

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
    const [cancelled, replaced] = [unique("SN"), unique("SN")];
    // A number parser would drop the zeros from a purely numeric serial.
    const kept = "004101";

    // The template opens a preview directly. Cancel writes nothing.
    const dialog = carbon.ui.in("dialog");
    await receipt.chooseSerialFile(
      csvOf("Part Number,Serial Number,Expiration Date", [
        [part.readableId, cancelled, "2027-01-31"]
      ])
    );
    await dialog.sees("1 to receive", "2 will stay open");
    await dialog.press("Cancel");
    await expectBox(page, part, 1, "");

    // An unfamiliar heading needs a choice before sending a preview.
    await receipt.chooseSerialFile(
      csvOf("Supplier code,S/N,Use By", [
        [part.readableId, replaced, "2027-01-31"]
      ])
    );
    const preview = page
      .getByRole("dialog")
      .getByRole("button", { name: "Preview" });
    await dialog.sees(
      /which column.*each field/i,
      "Carbon field",
      "CSV column",
      "Sample values",
      /Match Part Number to preview/i,
      /Entered At Receipt/i,
      /YYYY-MM-DD/,
      replaced,
      /^2027-01-31$/
    );
    await expect(preview).toBeDisabled();
    await dialog.choose("Part Number", "Supplier code");
    await dialog.sees(part.readableId);
    await expect(preview).toBeEnabled();
    await dialog.press("Preview", { saves: true });
    await dialog.sees("1 to receive");

    // The replacement file has recognized aliases and no longer has the
    // chosen column. Inspect the new matches without requesting another preview.
    await dialog.press("Replace file");
    await receipt.attachSerialFile(
      csvOf("Mfr Part,S/N,Use By,Supplier Lot", [
        [part.readableId, kept, "2027-06-30", "L-1"]
      ]),
      "supplier.csv"
    );
    await dialog.sees("1 to receive", "2 will stay open", /inventory.*post/i);
    const matches = page
      .getByRole("dialog")
      .getByText("Matched columns", { exact: true });
    await matches.click();
    await dialog.sees("Mfr Part", "S/N", "Use By", kept, /^2027-06-30$/);
    await matches.click();
    await dialog.press("Apply to draft", { saves: true });
    await carbon.ui.sees(/1 serial number added/, /select Post/i);

    // Before anything navigates: the inputs on the page hold what Apply wrote.
    await expect(
      page.getByLabel(`Received quantity for ${part.readableId}`)
    ).toHaveValue("1");
    await expectBox(page, part, 1, kept, /Jun 30, 2027/);

    await page.reload();
    await expectBox(page, part, 1, kept, /Jun 30, 2027/);
    await part.assert.hasStock(0);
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

    const headerMapping = countHeaderMappingRequests(page);
    // The first file's stored copy is held until the second is in. While a
    // file uploads the wizard takes no other, so the second comes after a
    // Cancel and a new wizard.
    const held = Promise.withResolvers<void>();
    const firstArrived = Promise.withResolvers<Request>();
    let firstUpload: Request | undefined;
    await page.route("**/storage/v1/object/**", async (route) => {
      const request = route.request();
      if (isImportUpload(request) && !firstUpload) {
        firstUpload = request;
        firstArrived.resolve(request);
        await held.promise;
      }
      await route.continue();
    });
    await receipt.chooseSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, first]]),
      "first.csv"
    );
    const heldUpload = await firstArrived.promise;
    await carbon.ui.in("dialog").press("Cancel");
    await carbon.ui.press("Import serial numbers");
    await receipt.attachSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, second]]),
      "second.csv"
    );
    await carbon.ui.in("dialog").sees("second.csv (1 row)");

    // The first upload now lands, after the second.
    const firstLanded = Promise.race([
      page.waitForEvent("requestfinished", (r) => r === heldUpload),
      page.waitForEvent("requestfailed", (r) => r === heldUpload)
    ]);
    held.resolve();
    await firstLanded;

    await receipt.applySerialFile();
    await expectBox(page, part, 1, second);
    await expect(
      page.getByLabel(`Received quantity for ${part.readableId}`)
    ).toHaveValue("1");
    // No date column, and no request to the header-mapping AI for it.
    expect(headerMapping).toEqual([]);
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

    await receipt.chooseSerialFile(csvOf(header, rows(1, 600)));
    const dialog = carbon.ui.in("dialog");
    await dialog.press("Apply to draft", { saves: true });
    // Rendering hundreds of boxes can outlast the success toast.
    // Verify the staged draft itself before choosing the second file.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect
      .poll(() => shownSerials(page))
      .toEqual(Array.from({ length: 600 }, (_, at) => serial(at + 1)));
    await receipt.chooseSerialFile(csvOf(header, rows(601, 1100)));
    await dialog.sees("600 already entered + 500 new = 1100 to receive");
    await dialog.press("Apply to draft", { saves: true });
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Every box, past the API's 1,000-row page, before anything navigates
    // and again after a reload.
    const all = Array.from({ length: 1100 }, (_, at) => serial(at + 1));
    await expect.poll(() => shownSerials(page)).toEqual(all);
    await expectBox(page, part, 1100, serial(1100), /Jun 30, 2027/);
    await expectBox(page, part, 1099, serial(1099), /Jan 31, 2027/);
    await page.reload();
    await expect.poll(() => shownSerials(page)).toEqual(all);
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

  test("when a scan finishes saving, only the latest uncanceled file requests a preview", async ({
    carbon,
    page
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 3, supplierUnitPrice: 9 });
    await order.finalize();
    await order.receive();
    const [manual, imported] = [unique("SN"), unique("SN")];

    // The serial typed by hand is still on its way when the import opens.
    const held = Promise.withResolvers<void>();
    const saveArrived = Promise.withResolvers<void>();
    await page.route("**/receipt/lines/tracking", async (route) => {
      if (isTrackingSave(route.request())) {
        saveArrived.resolve();
        await held.promise;
      }
      await route.continue();
    });
    const previews: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/import-serials")
      )
        previews.push(request.url());
    });
    const box = page.getByLabel(`Serial number 1 for ${part.readableId}`, {
      exact: true
    });
    await box.fill(manual);
    await box.press("Tab");
    await saveArrived.promise;

    try {
      // Both wizards wait on the same scan. Closing the first must also
      // cancel its pending request when the scan finally lands.
      await importWhileSaving(page, part.readableId, unique("SN"));
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await importWhileSaving(page, part.readableId, imported);
      expect(previews).toEqual([]);
    } finally {
      held.resolve();
    }

    await carbon.ui
      .in("dialog")
      .sees("1 already entered + 1 new = 2 to receive", "1 will stay open");
    const review = page.getByRole("dialog");
    await review.getByRole("button", { name: /Serials for/ }).click();
    await expect(
      review.getByRole("cell", { name: imported, exact: true })
    ).toBeVisible();
    expect(previews).toHaveLength(1);
    await page.unroute("**/receipt/lines/tracking");
  });

  test("a property edited while the first serial saves is saved before Preview reads the draft", async ({
    carbon,
    page
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
    await order.finalize();
    await order.receive();
    const [manual, imported, heatLot] = [
      unique("SN"),
      unique("SN"),
      unique("HL")
    ];

    await carbon.ui.press("Edit Properties");
    await carbon.ui.in("dialog").type("Label", "Heat Lot");
    await carbon.ui.in("dialog").press("Add Property");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const heatLotBox = page.getByLabel("Heat Lot", { exact: true });
    await expect(heatLotBox).toBeVisible();

    // The line's first serial save is held; the property is typed meanwhile,
    // when the line has no unit to hold it yet.
    const held = Promise.withResolvers<void>();
    const saveArrived = Promise.withResolvers<void>();
    let trackingSaves = 0;
    await page.route("**/receipt/lines/tracking", async (route) => {
      if (isTrackingSave(route.request()) && ++trackingSaves === 1) {
        saveArrived.resolve();
        await held.promise;
      }
      await route.continue();
    });
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      if (isTrackingSave(request)) sent.push(trackingKind(request) ?? "?");
      if (request.url().includes("/import-serials")) sent.push("preview");
    });
    const box = page.getByLabel(`Serial number 1 for ${part.readableId}`, {
      exact: true
    });
    // Each box saves as it is left; blur leaves it without entering another.
    await box.fill(manual);
    await box.blur();
    await saveArrived.promise;
    await heatLotBox.fill(heatLot);
    await heatLotBox.blur();

    try {
      await importWhileSaving(page, part.readableId, imported);
      expect(sent).toEqual(["serial"]);
    } finally {
      held.resolve();
    }

    await carbon.ui
      .in("dialog")
      .sees("1 already entered + 1 new = 2 to receive");
    // The serial, then the property it lets the line hold, then the preview.
    expect(sent).toEqual(["serial", "serialProperties", "preview"]);
    await carbon.ui.in("dialog").press("Cancel");
    await page.unroute("**/receipt/lines/tracking");
    await page.reload();
    await expect(page.getByLabel("Heat Lot", { exact: true })).toHaveValue(
      heatLot
    );
    await expectBox(page, part, 1, manual);
  });

  test("a serial save that was refused stops Preview, which says why", async ({
    carbon,
    page
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();

    // The server refuses the save, as it does a serial used elsewhere.
    await page.route("**/receipt/lines/tracking", (route) =>
      isTrackingSave(route.request())
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              data: null,
              error: { message: "Refused for this test" }
            })
          })
        : route.continue()
    );
    const previews: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/import-serials")
      )
        previews.push(request.url());
    });
    await carbon.ui.type(
      `Serial number 1 for ${part.readableId}`,
      unique("SN")
    );

    await carbon.ui.press("Import serial numbers");
    await receipt.attachSerialFile(
      csvOf("Part Number,Serial Number", [[part.readableId, unique("SN")]])
    );
    await carbon.ui
      .in("dialog")
      .sees(
        "Finish the receipt's changes first",
        `Serial 1 of ${part.readableId}: Refused for this test`
      );
    expect(previews).toEqual([]);
    await page.unroute("**/receipt/lines/tracking");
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
