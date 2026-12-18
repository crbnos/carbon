// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { activateAccountingValidator } from "~/modules/accounting/accounting.models";

const confirmation = form<TestFormInput<typeof activateAccountingValidator>>(
  "accounting.activation"
);

/** What the setup opens a new company's books with: cash, and the share
 *  capital it came from (a credit, so negative). Nothing else posts to 3010. */
export const OPENING_BALANCES = {
  "Bank - Cash": 500,
  "Common Stock / Share Capital": -500
};

/**
 * Turns accounting on for a new company, through the activation steps, with
 * the cutover date the page proposes: the first day of the company's month.
 * A company with nothing posted yet has no stock or assets to open; its
 * opening trial balance is `OPENING_BALANCES`, which Enable takes only once
 * it clears Migration Clearing.
 */
export async function activateAccounting(
  { app, ui }: RecordContext,
  companyName: string
) {
  await app.goto("/x/accounting/activation");
  await ui.press("Next");
  // Readiness: Next is a link only once every check passes.
  await ui.press("Next");
  await ui.sees("No item has stock on hand at the cutover date.");
  await ui.press("Next");
  await ui.sees("No fixed asset was acquired before the cutover date.");
  await ui.press("Next");

  const [[cash, cashBalance], [capital, capitalBalance]] =
    Object.entries(OPENING_BALANCES);
  await ui.type(`Balance for ${cash}`, cashBalance);
  await ui.press("Save Trial Balance", { saves: true });
  // Cash with nothing against it is left on Migration Clearing.
  await ui.press("Next");
  await ui.sees(/^Migration Clearing must total zero\./);
  await expect(ui.named("Enable accounting")).toBeDisabled();
  await ui.press("Back");

  await ui.type(`Balance for ${capital}`, capitalBalance);
  await ui.press("Save Trial Balance", { saves: true });
  await ui.press("Next");
  await ui.save(confirmation, { confirmation: companyName });
  await ui.sees("Accounting is enabled");
}
