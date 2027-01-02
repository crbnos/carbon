// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { endOfMonth, parseDate } from "@internationalized/date";
import { fullMonthOf, inDays, thisMonthStart } from "../records/made-up.ts";
import { onboard, signUp } from "../records/onboarding.ts";
import { type Carbon, expect, test } from "../test.ts";

/** A new person's company with accounting not yet set up, in a browser of
 *  its own: the company every test shares is set up already, and enabling
 *  is one-way, so what the Enable step refuses is seen here. */
async function unbookedCompany(carbon: Carbon) {
  const them = await carbon.browser.new();
  await signUp(
    them.page,
    them,
    `${crypto.randomUUID().slice(0, 8)}@example.com`
  );
  const { company } = await onboard(them);
  await expect
    .poll(() => new URL(them.page.url()).pathname, { timeout: 30_000 })
    .toMatch(/^\/x(\/|$)/);
  return { ...them, companyName: company.name ?? "" };
}

// The company every test shares is set up for accounting by the setup
// (`activateAccounting`), with its opening balances: what it leaves is
// checked here.
test.describe("accounting.activation", () => {
  test("the opening balances entered at setup are the company's opening journal", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/accounting/journals?search=Opening Balance");
    await ui.named("JE-").click();
    await ui.line("1010").shows({ debit: 500 });
    await ui.line("3010").shows({ credit: 500 });
  });

  test("a company set up for accounting posts in the period of its month", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/settings/accounting");
    await ui.sees(/^Accounting since /);
    await app.goto("/x/accounting/periods");
    await ui.in("row", { holding: fullMonthOf(inDays(0)) }).sees("Active");
  });

  test("an opening deposit stays locked after completion until the first reconciliation is reopened", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const dialog = ui.in("dialog");
    const openingDate = parseDate(thisMonthStart())
      .subtract({ days: 1 })
      .toString();
    await app.goto("/x/accounting/bank-accounts/new");
    await dialog.type("Name", "Operating");
    await dialog.choose("GL Account", "1010 Bank - Cash");
    await dialog.type("Last 4 Digits", "1234");
    await dialog.type("Opening Statement Date", openingDate);
    await dialog.press("Save", { saves: true });
    await ui.sees("Operating");

    const [year, month, day] = inDays(0).split("-");
    const drawer = page.getByRole("dialog");
    const warning = drawer.getByRole("status").filter({
      hasText: /Only the last four digits matched/
    });
    const preview = async (button: string, amount: number) => {
      await dialog.attach(button, {
        name: "deposit.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          `Date,Amount,Account\n${month}/${day}/${year},${amount}.00,00001234\n`
        )
      });
      await dialog.type("Account Number or IBAN", "Account");
      await dialog.press("Preview");
      await expect(warning).toBeVisible();
      await dialog.sees(
        /New transactions.*1/,
        "First new transactions",
        new RegExp(String(amount))
      );
    };
    const importStatement = async () => {
      const commit = page.getByRole("button", {
        name: "Import Statement",
        exact: true
      });
      await expect(commit).toBeDisabled();
      await page
        .getByRole("checkbox", {
          name: "I reviewed the account and transactions"
        })
        .check();
      await dialog.press("Import Statement", { saves: true });
      await ui.sees("Operating");
    };
    // A rejected file and its replacement should show feedback at the same inset.
    await app.goto("/x/accounting/bank-accounts/import");
    await dialog.attach("Upload statement", {
      name: "ambiguous.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`Date,Amount,Amount\n${month}/${day}/${year},1,2\n`)
    });
    await dialog.press("Preview");
    const error = drawer.getByRole("alert");
    await expect(error).toContainText("Duplicate CSV column");
    const errorBox = await error.boundingBox();
    if (!errorBox) throw new Error("The statement error is not visible");

    await preview("Replace statement", 450);
    await expect(error).toHaveCount(0);
    expect(await warning.boundingBox()).toMatchObject({
      x: errorBox.x,
      width: errorBox.width
    });
    await importStatement();

    await app.goto("/x/accounting/bank-accounts/import");
    await dialog.press("Undo a statement import");
    await dialog.press("Undo Import");
    await ui.press("Remove Import", { saves: true });
    await ui.sees("Operating");
    await app.goto("/x/accounting/bank-accounts/import");
    await preview("Upload statement", 500);
    await importStatement();

    await app.goto("/x/settings/company");
    await ui.sees("A company bank register has an opening balance or activity");

    await app.goto("/x/accounting/bank-reconciliations/new");
    await dialog.type("Statement Date", inDays(0));
    await dialog.type("Ending Statement Balance", 500);
    await dialog.press("Start Reconciliation", { saves: true });
    await ui.press("Select Outstanding Opening Items");
    const deposit = page.getByRole("checkbox", {
      name: /Select Opening Balance/
    });
    await deposit.click();
    await ui.press("Carry Forward (1)", { saves: true });
    await ui.press("Close");
    // The opening picker and the unmatched tab briefly show the same deposit.
    await ui.sees("Select Outstanding Opening Items");
    const transaction = page.getByRole("checkbox", {
      name: /Select Transaction/
    });
    const matchAndComplete = async () => {
      await expect(ui.named("Complete Reconciliation")).toBeDisabled();
      await deposit.click();
      await expect(ui.named("Match Selected")).toBeDisabled();
      await transaction.click();
      await ui.press("Match Selected", { saves: true });
      await ui.press("Complete Reconciliation");
      await dialog.press("Complete Reconciliation", { saves: true });
      // The redirect keeps the same record open. A reload can hide a stale tab.
      await ui.sees("Completed", "Match 1");
      await ui.lacks("Unmatch");
      const amounts = page.getByRole("cell").filter({ hasText: "$500.00" });
      await expect(amounts).toHaveCount(2);
      for (const amount of await amounts.all()) {
        await expect(amount).toBeInViewport({ ratio: 1 });
      }
    };
    await matchAndComplete();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await ui.sees("Completed", "Match 1");
    await page.getByRole("tab", { name: /^Unmatched/ }).click();
    await ui.lacks("Match Selected");

    await ui.press("More options");
    await ui.press("Reopen Reconciliation");
    await dialog.press("Reopen Reconciliation", { saves: true });
    await ui.sees("In Progress");
    await ui.press("Matched Groups (1)");
    await ui.press("Unmatch", { saves: true });
    await ui.sees("No matched groups");
    await page.getByRole("tab", { name: /^Unmatched/ }).click();
    await matchAndComplete();

    await app.goto("/x/accounting/periods");
    await ui.press(fullMonthOf(inDays(0)));
    // A statement through today covers this period only on its last day.
    const statementDate = parseDate(inDays(0));
    await ui
      .in("row", { holding: "Reconcile bank accounts" })
      .sees(
        statementDate.compare(endOfMonth(statementDate)) === 0 ? "Done" : "Open"
      );
  });

  test("enable names each control account and bank register whose opening balance does not tie out", async ({
    carbon
  }) => {
    test.setTimeout(180_000);
    const { app, ui } = await unbookedCompany(carbon);

    // A register with an opening statement and no outstanding items: its
    // statement balance alone must equal the cash on the trial balance.
    const dialog = ui.in("dialog");
    await app.goto("/x/accounting/bank-accounts/new");
    await dialog.type("Name", "Operating");
    await dialog.choose("GL Account", "1010 Bank - Cash");
    await dialog.type(
      "Opening Statement Date",
      parseDate(thisMonthStart()).subtract({ days: 1 }).toString()
    );
    await dialog.press("Save", { saves: true });
    await ui.sees("Operating");

    // Inventory and GR/IR asserted with nothing in Carbon behind them: they
    // cancel out, so Migration Clearing is zero and only the control check
    // refuses them.
    await app.goto("/x/accounting/activation/trial-balance");
    await ui.type("Balance for Bank - Cash", 500);
    await ui.type("Balance for Common Stock / Share Capital", -500);
    await ui.type("Balance for Raw Materials", 100);
    await ui.type("Balance for GR/IR Clearing", -100);
    await ui.press("Save Trial Balance", { saves: true });

    await app.goto("/x/accounting/activation/enable");
    await ui.sees(
      "Control accounts must reconcile with the trial balance",
      /^1210 Raw Materials: asserted \$100\.00, Carbon \$0\.00, difference \$100\.00$/,
      // A credit shows with the true minus sign (U+2212).
      /^2125 GR\/IR Clearing: asserted \u2212\$100\.00, Carbon \$0\.00, difference \u2212\$100\.00$/,
      "Bank registers must reconcile before enabling",
      /^Bank opening for Operating \(.+\) differs from the ledger by -500 \(statement 0, uncleared 0, implied book 0, ledger 500\)\.$/
    );
    await ui.lacks(/^Migration Clearing must total zero\./);
    await expect(ui.named("Enable accounting")).toBeDisabled();
  });

  test("with no FIFO or LIFO stock at the cutover, enable offers no choice to preserve cost layers", async ({
    carbon
  }) => {
    test.setTimeout(180_000);
    const { app, ui, companyName } = await unbookedCompany(carbon);

    await app.goto("/x/accounting/activation/inventory");
    await ui.sees(
      "No item has stock on hand at the cutover date.",
      /On the Enable step, you can preserve individual pre-cutover FIFO, LIFO, and serial cost layers/
    );
    await ui.lacks("Historical FIFO, LIFO, and serial cost layers");

    // The choice shows only for FIFO or LIFO stock on hand before the
    // cutover, which a new company cannot have: stock it takes in now is
    // after the cutover, and opening layers are imported only through the API.
    await app.goto("/x/accounting/activation/enable");
    await ui.sees(`Type ${companyName} to confirm`, "This cannot be undone.");
    await ui.lacks(
      "Preserve pre-cutover FIFO, LIFO, and serial cost layers",
      "Preserved opening cost layers"
    );
  });
});
