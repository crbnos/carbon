// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getTestId } from "@carbon/testing";
import { createUi, expect, unique } from "@carbon/testing/helpers";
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

test("a payment term changed after preview requires a fresh due date and a second confirmation", async ({
  carbon,
  page
}) => {
  const term = unique("Invoice term");
  const customer = await carbon.customer.create();
  const { name: service } = await carbon.service.create();
  const accounting = await page.context().newPage();
  const terms = createUi(accounting);
  await accounting.goto(
    new URL("/x/accounting/payment-terms/new", page.url()).href
  );
  await terms.fill("name", term);
  await terms.fill("daysDue", 30);
  await terms.press("Save", { saves: true });
  await terms.press(term);

  const invoice = await carbon.salesInvoice.create({
    customer,
    paymentTerm: term
  });
  await invoice.addLine({ service, quantity: 1, unitPrice: 100 });
  const today = inDays(0);
  const net30 = inDays(30);
  const dialog = carbon.ui.dialog("salesInvoice.post");
  const post = dialog.named("Post Invoice");
  await carbon.ui.action("salesInvoice.post").tap();
  await dialog.sees("Due Date", net30);
  await expect(post).toBeEnabled();

  // Run the term edit after the browser has submitted its confirmation and
  // before the server receives it. A background refetch may otherwise show
  // the new due date before the click, which is already safe to confirm.
  await page.route(
    (url) =>
      url.pathname.replace(/\.data$/, "") ===
      `/x/sales-invoice/${invoice.id}/post`,
    async (route) => {
      try {
        await terms.fill("daysDue", 0);
        await terms.press("Save", { saves: true });
        await expect(terms.named(term)).toBeVisible();
      } finally {
        await route.continue();
      }
    },
    { times: 1 }
  );

  // Hold the real refresh to observe Post while the new due date is loading.
  const isRefresh = (url: URL) =>
    url.pathname === `/api/sales-invoice/${invoice.id}/posting-date` &&
    url.searchParams.has("refresh");
  const releaseRefresh = Promise.withResolvers<void>();
  await page.route(isRefresh, async (route) => {
    await releaseRefresh.promise;
    await route.continue();
  });
  try {
    await Promise.all([
      page.waitForRequest((request) => isRefresh(new URL(request.url()))),
      post.click()
    ]);
    await expect(post).toBeDisabled();
  } finally {
    releaseRefresh.resolve();
  }
  await dialog.sees(
    /Review the updated due date before posting/,
    "Due Date",
    today
  );
  await accounting.goto(
    new URL(`/x/sales-invoice/${invoice.id}`, page.url()).href
  );
  await terms.status().sees("Draft");
  await accounting.close();
  await dialog.submit();
  await invoice.assert.hasStatus("Submitted");
  await expect(page.getByTestId(getTestId("field", "dateDue"))).toContainText(
    formatDate(today)
  );
  await invoice.assert.hasJournal(
    { "1110": { debit: 100 }, "4010": { credit: 100 } },
    today
  );
});
