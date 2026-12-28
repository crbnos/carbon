// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { endOfMonth, parseDate } from "@internationalized/date";
import { fullMonthOf, inDays, thisMonthStart } from "../records/made-up.ts";
import { expect, test } from "../test.ts";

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

  test("the first bank statement can clear a deposit posted before the register was opened", async ({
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
    const upload = async (amount: number) => {
      await app.goto("/x/accounting/bank-accounts/import");
      await dialog.attach("Upload statement", {
        name: "deposit.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          `Date,Amount,Account\n${month}/${day}/${year},${amount}.00,00001234\n`
        )
      });
      await dialog.type("Account Number or IBAN", "Account");
      await dialog.press("Preview");
      await dialog.sees(
        /Only the last four digits matched/,
        /New transactions.*1/,
        "First new transactions",
        new RegExp(String(amount))
      );
      await dialog.press("Import Statement", { saves: true });
      await ui.sees("Operating");
    };
    await upload(450);
    await app.goto("/x/accounting/bank-accounts/import");
    await dialog.press("Undo a statement import");
    await dialog.press("Undo Import");
    await ui.press("Remove Import", { saves: true });
    await ui.sees("Operating");
    await upload(500);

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
    await deposit.click();
    await page.getByRole("checkbox", { name: /Select Transaction/ }).click();
    await ui.press("Match Selected", { saves: true });
    await ui.press("Complete Reconciliation");
    await dialog.press("Complete Reconciliation", { saves: true });
    await ui.sees("Completed");
    await page.reload();
    await ui.sees("Completed");
    await expect(
      page.getByRole("button", { name: "Match Selected" })
    ).toHaveCount(0);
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
});
