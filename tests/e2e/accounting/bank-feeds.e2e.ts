// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// The company has no consent yet. Only the user can grant access at Plaid.
test("a company can reach Plaid setup directly from its bank registers", async ({
  page,
  baseURL,
  ui
}) => {
  await createApp(page, baseURL ?? "").goto("/x/accounting/bank-accounts");
  await ui.named("Bank Feeds").click();
  await ui.named("Plaid settings").click();
  await ui.sees("Plaid", "Install");
});
