// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { text } from "node:stream/consumers";
import { expect, unique } from "@carbon/testing/helpers";
import { type Carbon, test } from "../test.ts";

async function serialReceipt(carbon: Carbon, purchaseQuantity = 3) {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Serial" });
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity, supplierUnitPrice: 9 });
  await order.finalize();
  return { part, receipt: await order.receive() };
}

async function zeroReceived({ page, ui }: Carbon, partNumber: string) {
  const quantity = page.getByLabel(`Received quantity for ${partNumber}`);
  await quantity.fill("0");
  await quantity.press("Tab");
  await ui.idle();
  await page.reload();
  await expect(quantity).toHaveValue("0");
  return quantity;
}

function supplierFile(part: { readableId: string }, serials: string[]) {
  return [
    "Part Number,Serial Number",
    ...serials.map((serial) => `${part.readableId},${serial}`)
  ].join("\n");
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
      "Part Number,Serial Number,Customer code",
      ",,",
      `${part.readableId},${unique("SN")},${part.readableId}`,
      "",
      `${otherPart},${otherSerial},${part.readableId}`
    ].join("\r\n")
  );
  const dialog = carbon.ui.in("dialog");
  // The count excludes blank rows, but the error names the physical CSV line.
  await dialog.sees("serials.csv (2 rows)");
  await dialog.sees(
    /No changes were made/,
    /complete file/i,
    "Matched columns"
  );
  const errorRow = page
    .getByRole("dialog")
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: otherSerial, exact: true })
    });
  await expect(errorRow.getByRole("cell")).toHaveText([
    "5",
    otherPart,
    otherSerial,
    `Part ${otherPart} is not on this receipt`
  ]);
  await expect(
    page.getByRole("button", { name: "Apply to draft" })
  ).toHaveCount(0);
  // Correct a bad automatic match without re-uploading. Cancel still leaves
  // the original draft untouched after the corrected preview succeeds.
  await page
    .getByRole("dialog")
    .getByText("Matched columns", { exact: true })
    .click();
  await dialog.choose("Part Number", "Customer code");
  await dialog.press("Preview", { saves: true });
  await dialog.sees("1 already entered + 2 new = 3 to receive");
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
    await carbon.ui.sees(/1 serial number added/);
    await scanner.reload();
    await expect(quantity).toHaveValue("2");
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).toHaveValue(scanned);
    await expect(boxes.nth(1)).toHaveValue(fromFile);
  } finally {
    await scanner.close();
  }
});

test("a saved serial in box five leaves two boxes to fill when the file adds two units", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon, 10);
  const saved = unique("SN");
  const first = unique("SN");
  const second = unique("SN");
  await carbon.ui.type(`Serial number 5 for ${part.readableId}`, saved);
  await receipt.chooseSerialFile(supplierFile(part, [first, second]));
  const dialog = carbon.ui.in("dialog");
  const line = page
    .getByRole("dialog")
    .getByRole("button", { name: /Serials for/ });
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(line).not.toContainText("1 already entered + 2 new = 5");
  await dialog.sees(
    /5 to receive/,
    /3 serial numbers entered/,
    /1 previously entered/,
    /2 new/,
    /2 boxes still to fill/,
    "5 will stay open"
  );
  await line.click();
  const savedRow = page
    .getByRole("dialog")
    .getByRole("row")
    .filter({ hasText: saved });
  await expect(savedRow.getByRole("cell").first()).toHaveText("5");
  await dialog.press("Apply to draft", { saves: true });
  await carbon.ui.sees(/2 serial numbers added/);
  const boxes = page.getByPlaceholder(/^Serial \d+$/);
  await expect(boxes).toHaveCount(5);
  for (const [index, value] of [first, second, "", "", saved].entries()) {
    await expect(boxes.nth(index)).toHaveValue(value);
  }
});

test("at zero received, the header-only template works after rejected file selections", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon);
  const quantity = await zeroReceived(carbon, part.readableId);
  const action = page.getByRole("button", {
    name: "Import serial numbers",
    exact: true
  });
  await expect(action).toHaveAccessibleDescription(/supplier CSV/);
  await action.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(action).toBeFocused();
  await expect(
    page.getByText(/from a supplier CSV/).filter({ visible: true })
  ).toBeVisible();
  await action.press("Enter");
  const dialog = carbon.ui.in("dialog");
  await dialog.sees(
    /one row per serialized unit/i,
    /no quantity column/i,
    /leading zeros/i
  );
  const downloading = page.waitForEvent("download");
  await dialog.press("Download template");
  const template = await downloading;
  const header = (await text(await template.createReadStream())).trim();
  expect(header).toBe("Part Number,Serial Number,Expiration Date");

  const error = page.getByRole("dialog").getByRole("alert");
  await dialog.attach("Choose a CSV file", {
    name: "packing.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("not a CSV")
  });
  await expect(error).toContainText(/CSV/);
  await dialog.attach("Choose a CSV file", {
    name: "large.csv",
    mimeType: "text/csv",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1)
  });
  await expect(error).toContainText(/5 MB or less/);
  const serial = unique("SN");
  await receipt.attachSerialFile(`${header}\n${part.readableId},${serial},`);
  await receipt.applySerialFile();
  await expect(quantity).toHaveValue("1");
  await expect(page.getByPlaceholder("Serial 1", { exact: true })).toHaveValue(
    serial
  );
});

test("on a phone, a long supplier heading stays readable and only the six delivered units count", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon, 10);
  await zeroReceived(carbon, part.readableId);
  await page.setViewportSize({ width: 390, height: 844 });

  const heading =
    "ManufacturerAssignedComponentIdentifierOnTheCustomerPurchaseOrder";
  const serials = ["004101", "004102", "004103", "004104", "004105", "004106"];
  await receipt.chooseSerialFile(
    [
      `${heading},S/N`,
      ",",
      "  ,  ",
      ...serials.map((serial) => `${part.readableId},${serial}`)
    ].join("\n")
  );
  const dialog = carbon.ui.in("dialog");
  const modal = page.getByRole("dialog");
  await dialog.sees("serials.csv (6 rows)");
  await modal
    .getByRole("button", { name: "Part Number", exact: true })
    .filter({ hasText: "Choose a column" })
    .click();
  // A truncated heading still has its full text in the DOM. Check that the
  // text fits before choosing a column and again after closing the list.
  const fits = (el: HTMLElement | SVGElement) =>
    el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
  const option = page.getByRole("option", { name: heading, exact: true });
  const optionText = option.getByText(heading, { exact: true });
  await expect(optionText).toBeVisible();
  expect(await optionText.evaluate(fits)).toBe(true);
  await option.click();
  const selected = modal
    .getByRole("button", { name: "Part Number", exact: true })
    .getByText(heading, { exact: true });
  await expect(selected).toBeVisible();
  expect(await selected.evaluate(fits)).toBe(true);

  const samples = modal.getByRole("list", { name: "Sample values" });
  await expect(samples.getByRole("listitem")).toHaveText([
    part.readableId,
    "004101",
    "004102",
    "004103"
  ]);
  await dialog.press("Preview", { saves: true });
  await dialog.sees("6 to receive", "4 will stay open");
  await dialog.lacks(/6 new/, /0 now/);
  await dialog.press("Cancel");
});

test("ambiguous serial columns need a choice, kept on replacement until corrected", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon);
  const dialog = carbon.ui.in("dialog");
  const modal = page.getByRole("dialog");
  const preview = modal.getByRole("button", { name: "Preview", exact: true });
  const apply = modal.getByRole("button", { name: "Apply to draft" });
  let requests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/import-serials")
    )
      requests++;
  });

  await receipt.chooseSerialFile(
    `Part Number,Serial Number,S/N\n${part.readableId},001011,002022`
  );
  await dialog.sees(/more than one column/i, /Match Serial Number to preview/i);
  await expect(preview).toBeDisabled();
  await dialog.choose("Serial Number", "S/N");
  await dialog.sees("002022");
  await expect(preview).toBeEnabled();
  expect(requests).toBe(0);
  await dialog.press("Preview", { saves: true });
  await expect(apply).toBeEnabled();
  expect(requests).toBe(1);

  // The same columns in a different order still have a known match.
  await dialog.press("Replace file");
  await receipt.attachSerialFile(
    `S/N,Part Number,Serial Number\n003033,${part.readableId},004044`,
    "replacement.csv"
  );
  await dialog.sees("replacement.csv (1 row)", "1 to receive");
  await modal.getByText("Matched columns", { exact: true }).click();
  await dialog.sees("003033");
  await dialog.choose("Serial Number", "Serial Number");
  await dialog.sees("004044");
  await expect(apply).toHaveCount(0);
  await expect(preview).toBeEnabled();
  expect(requests).toBe(2);

  await dialog.press("Preview", { saves: true });
  await expect(apply).toBeEnabled();
  expect(requests).toBe(3);
  await receipt.applySerialFile();
  await expect(page.getByPlaceholder("Serial 1", { exact: true })).toHaveValue(
    "004044"
  );
  expect(requests).toBe(4);
});

test("a supporting CSV stays an attachment until imported, and applying it twice counts only new units", async ({
  carbon,
  page
}) => {
  const { part, receipt } = await serialReceipt(carbon, 10);
  const scanned = [unique("SN"), unique("SN")];
  const added = Array.from({ length: 6 }, () => unique("SN"));
  const csv = supplierFile(part, [...scanned, ...added]);
  await carbon.ui.attach("Attach supporting documents", {
    name: "packing.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv)
  });
  await carbon.ui.sees("packing.csv");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const boxes = page.getByPlaceholder(/^Serial \d+$/);
  await expect(boxes).toHaveCount(10);
  await expect(boxes.first()).toHaveValue("");
  for (const [index, serial] of scanned.entries()) {
    await boxes.nth(index).fill(serial);
    await boxes.nth(index).press("Enter");
    await expect(boxes.nth(index + 1)).toBeFocused();
  }

  await receipt.chooseSerialFile(csv);
  const dialog = carbon.ui.in("dialog");
  await dialog.sees(
    "2 already entered + 6 new = 8 to receive",
    "2 will stay open"
  );
  await dialog.press("Apply to draft", { saves: true });
  await carbon.ui.sees(/6 serial numbers added/);
  await expect(boxes).toHaveCount(8);
  await receipt.chooseSerialFile(csv);
  await dialog.press("Apply to draft", { saves: true });
  await carbon.ui.sees(/already on your draft/);
  await carbon.ui.lacks(/serial numbers? added/);
  await expect(boxes).toHaveCount(8);
});

test("a repeated part shows its separate receipt lines, splits and the other part posting with them", async ({
  carbon,
  page
}) => {
  const supplier = await carbon.approvedSupplier();
  const part = await carbon.part.create({ itemTrackingType: "Serial" });
  const other = await carbon.part.create();
  const order = await carbon.purchaseOrder.create({ supplier });
  await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
  await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
  await order.addLine({
    part: other,
    purchaseQuantity: 7,
    supplierUnitPrice: 3
  });
  await order.finalize();
  const receipt = await order.receive();
  const dialog = carbon.ui.in("dialog");
  await carbon.ui.press(`Line options for ${part.readableId}`);
  await carbon.ui.press("Split receipt line");
  await dialog.type("Quantity", 1);
  await dialog.press("Split Line", { saves: true });
  await carbon.ui.sees("Receipt line 4");

  await receipt.chooseSerialFile(
    supplierFile(
      part,
      Array.from({ length: 4 }, () => unique("SN"))
    )
  );
  const review = page.getByRole("dialog");
  const proposals = review.getByRole("button", {
    name: `Serials for ${part.readableId}`
  });
  await expect(proposals).toHaveCount(2);
  for (const proposal of await proposals.all()) {
    await expect(proposal).toHaveAccessibleDescription(/Receipt line \d/);
    await proposal.click();
  }
  const splits = review.getByRole("table", {
    name: /Receipt line \d.*1 to receive/
  });
  await expect(splits).toHaveCount(2);
  const additional = review
    .getByRole("listitem")
    .filter({ hasText: other.readableId });
  await expect(additional).toContainText(/Receipt line \d.*7/);
  await dialog.press("Cancel");
});
