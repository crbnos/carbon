// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, type Ui } from "@carbon/testing/helpers";

/**
 * After a save Carbon checks against the company's rules: waits until it either
 * went through (`saved`) or asks about a rule it broke. The question fails the
 * test unless `acknowledgeWarnings` says breaking the rule is not the point.
 */
export async function acknowledgeRules(
  ui: Ui,
  saved: () => Promise<boolean>,
  { acknowledgeWarnings = false }: { acknowledgeWarnings?: boolean }
) {
  const warnings = ui.dialog("ruleViolation");
  const asked = warnings.action("submit").locator;
  await expect
    .poll(async () => (await asked.isVisible()) || (await saved()), {
      message: "the save neither finished nor asked about a rule",
      timeout: 30_000
    })
    .toBe(true);
  if (!(await asked.isVisible())) return;
  if (!acknowledgeWarnings) {
    throw new Error(
      "this broke a company rule; pass acknowledgeWarnings if that is intended"
    );
  }
  await warnings.submit();
}
