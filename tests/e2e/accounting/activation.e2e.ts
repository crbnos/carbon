// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { fullMonthOf, inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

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
});
