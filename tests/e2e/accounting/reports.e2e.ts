// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFile } from "node:fs/promises";
import { createApp } from "@carbon/testing/helpers";
import { expect, test } from "../test.ts";

// Account 3010 holds only the opening balance the setup entered: 500.00 of
// share capital, dated the day before the company's cutover, the first of
// this month (`activateAccounting`).
const CAPITAL = "3010";

test.describe("accounting.reports", () => {
  test("an account's ledger lists the entries of the period it is opened for", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const capital = async () => {
      await ui.type("Search accounts", CAPITAL);
      return ui.in("treeitem", { holding: CAPITAL });
    };

    // Since the company began: the opening entry, dated before this month.
    await app.goto("/x/accounting/charts");
    await (await capital()).named(/500\.00/).click();
    await ui
      .in("dialog")
      .sees("Common Stock / Share Capital", "All Time", "Opening Balance");
    await ui.in("dialog").sees(/500\.00/);
    await page.keyboard.press("Escape");

    // This month: no entry yet, so it closes on what it opened with.
    await ui.press("Last 6 Months");
    await ui.named("This Month").click();
    await (await capital()).named(/0\.00/).click();
    await ui.in("dialog").sees("No transactions in this period");
    // Closing the ledger goes back to the chart of the same month.
    await page.keyboard.press("Escape");
    await ui.sees("This Month", "Net Change");

    await app.goto("/x/accounting/charts");
    await (await capital()).named(/500\.00/).click();
    await ui.in("dialog").named("JE-").click();
    await ui.line("1010").shows({ debit: 500 });
    await ui.line(CAPITAL).shows({ credit: 500 });
  });

  test("ending cash agrees with the opening ledger and the downloaded cash flow CSV", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/reports/cash-flow-statement");
    const label = "Cash at End of Period";
    await ui.in("row", { holding: label }).sees(/500\.00/);

    const downloading = page.waitForEvent("download");
    await ui.press("Download");
    const csv = await readFile(
      (await (await downloading).path()) ?? "",
      "utf8"
    );
    const ending = csv.split("\n").find((line) => line.includes(label));
    expect(Number(ending?.split(",").at(-1)?.replaceAll('"', ""))).toBe(500);
  });

  test("the balance sheet, its ledger drawer and the downloaded CSV agree on an account's balance", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/reports/balance-sheet");
    await ui.type("Search accounts", CAPITAL);
    await ui.in("row", { holding: CAPITAL }).sees(/500\.00/);

    const downloading = page.waitForEvent("download");
    await ui.press("Download");
    const csv = await readFile(
      (await (await downloading).path()) ?? "",
      "utf8"
    );
    // Its latest column: what the company holds today.
    const line = csv
      .split("\n")
      .map((row) => row.split(",").map((cell) => cell.replaceAll('"', "")))
      .find(([number]) => number === CAPITAL);
    expect(Math.abs(Number(line?.at(-1)))).toBe(500);

    await page.getByRole("rowheader").filter({ hasText: CAPITAL }).click();
    await ui.in("dialog").sees("Common Stock / Share Capital", /500\.00/);
  });
});
