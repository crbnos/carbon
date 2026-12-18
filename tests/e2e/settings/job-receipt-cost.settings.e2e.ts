// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test("proportional job costs are off by default and persist across page loads", async ({
  carbon,
  page,
  ui
}) => {
  const label = "Allocate job costs proportionally";
  await carbon.app.goto("/x/settings/production");
  const proportional = ui.switch(label);
  await expect(proportional).not.toBeChecked();
  try {
    await ui.press(label, { saves: true });
    await page.reload();
    await expect(proportional).toBeChecked();
  } finally {
    if (await proportional.isChecked()) {
      await ui.press(label, { saves: true });
    }
  }
  await page.reload();
  await expect(proportional).not.toBeChecked();
});
