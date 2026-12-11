// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getTestId } from "@carbon/testing";
import { expect } from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import { parseDate } from "@internationalized/date";
import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test("posting an order invoice defaults to its draft issue date, previews its due date and books revenue on that day", async ({
  carbon,
  page
}) => {
  const today = inDays(0);
  const tomorrow = inDays(1);
  const yesterday = inDays(-1);
  const invoiceDate = yesterday < thisMonthStart() ? today : yesterday;
  const dueDate = parseDate(invoiceDate).add({ days: 30 }).toString();
  const customer = await carbon.customer.create();
  const part = await carbon.part.create();
  const order = await carbon.salesOrder.create({ customer });
  await order.addLine({ part, saleQuantity: 1, unitPrice: 100 });
  await order.confirm();
  const invoice = await order.invoice();

  // Set Date Issued on the draft, as the finance user does.
  const issuedField = page.getByTestId(getTestId("field", "dateIssued"));
  async function setDateIssued(date: string, fromDate: string) {
    await issuedField.getByRole("button").click();
    if (date.slice(0, 7) !== fromDate.slice(0, 7)) {
      await page
        .getByRole("button", {
          name: date > fromDate ? "Next" : "Previous",
          exact: true
        })
        .click();
    }
    await page
      .getByRole("grid")
      .getByText(String(parseDate(date).day), { exact: true })
      .filter({ visible: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(issuedField.getByRole("button")).toHaveText(formatDate(date));
  }
  const dialog = carbon.ui.dialog("salesInvoice.post");
  await setDateIssued(tomorrow, today);
  await carbon.ui.action("salesInvoice.post").tap();
  await dialog.shows({ postingDate: today });
  await dialog.sees("Invoice Date", "Due Date", inDays(30));
  const post = dialog.named("Post Invoice");
  await expect(post).toBeEnabled();
  await page
    .getByTestId(getTestId("field", "postingDate"))
    .getByRole("button")
    .click();
  await page.getByRole("button", { name: "Clear Invoice Date" }).click();
  await page.keyboard.press("Escape");
  await expect(post).toBeDisabled();
  await dialog.press("Cancel");

  await setDateIssued(invoiceDate, tomorrow);
  await carbon.ui.action("salesInvoice.post").tap();
  await dialog.shows({ postingDate: invoiceDate });
  await dialog.sees("Invoice Date", "Due Date", dueDate);

  // Changing the date updates the term-derived due date. A date in the
  // preceding month is refused; returning to the draft date clears the refusal.
  const beforeCutover = parseDate(thisMonthStart()).subtract({ days: 1 });
  await dialog.type("Invoice Date", beforeCutover.toString());
  await dialog.sees(
    "Can't post on this date",
    /before the accounting cutover/,
    beforeCutover.add({ days: 30 }).toString()
  );
  await expect(post).toBeDisabled();
  await dialog.type("Invoice Date", invoiceDate);
  await dialog.sees(dueDate);
  await dialog.submit();
  await invoice.assert.hasJournal(
    { "1110": { debit: 100 }, "4010": { credit: 100 } },
    invoiceDate
  );
});

test("a stale due date requires a refreshed preview and a second confirmation", async ({
  carbon,
  page
}) => {
  const customer = await carbon.customer.create();
  const { name: service } = await carbon.service.create();
  const invoice = await carbon.salesInvoice.create({ customer });
  await invoice.addLine({ service, quantity: 1, unitPrice: 100 });

  const today = inDays(0);
  const net30 = inDays(30);
  const previewPath = `/api/sales-invoice/${invoice.id}/posting-date`;
  // Simulate an earlier preview computed when this Net 30 invoice was
  // prepaid. The real post must compare the exact date shown in the dialog.
  const freshPreview = Promise.withResolvers<void>();
  let firstRead = true;
  await page.route(
    (url) => url.pathname === previewPath,
    async (route) => {
      if (firstRead) {
        firstRead = false;
        await route.fulfill({
          json: { data: { postingDate: today, dateDue: today }, error: null }
        });
      } else {
        await freshPreview.promise;
        await route.continue();
      }
    }
  );

  const dialog = carbon.ui.dialog("salesInvoice.post");
  const post = dialog.named("Post Invoice");
  try {
    await carbon.ui.action("salesInvoice.post").tap();
    await dialog.sees("Due Date", today);
    await expect(post).toBeEnabled();
    const refreshing = page.waitForRequest(
      (request) => new URL(request.url()).pathname === previewPath
    );
    await post.click();
    await refreshing;
    await expect(post).toBeDisabled();
  } finally {
    freshPreview.resolve();
  }

  await dialog.sees(/Review the updated due date before posting/, net30);
  await dialog.submit();
  await invoice.assert.hasStatus("Submitted");
  await invoice.assert.hasJournal(
    { "1110": { debit: 100 }, "4010": { credit: 100 } },
    today
  );
});
