// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { activateAccountingValidator } from "~/modules/accounting/accounting.models";

const enable = form<TestFormInput<typeof activateAccountingValidator>>(
  "accounting.activation"
);

/** Turns accounting on for a new company, through the activation steps, with
 *  the cutover date the page proposes: the first day of the company's month. */
export async function activateAccounting(
  { app, ui }: RecordContext,
  companyName: string
) {
  await app.open("/x/accounting/activation");
  // Chart, Readiness, Inventory, Fixed assets, Trial balance, then Enable.
  for (let step = 0; step < 5; step++) await ui.press("Next");
  await ui.save(enable, { confirmation: companyName });
  await ui.sees("Accounting is enabled");
}
