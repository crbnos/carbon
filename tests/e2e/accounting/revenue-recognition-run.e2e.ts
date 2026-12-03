// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { fullMonthOf, inDays } from "../records/made-up.ts";
import { expect, test } from "../test.ts";

test.describe("accounting.revenue-recognition-run", () => {
  test("no run is made for a month that has not started", async ({
    page,
    ui
  }) => {
    const later = inDays(40);
    await page.goto("/x/accounting/revenue-recognition-runs");
    await ui.press("New Run");
    await ui.type("Period end", later);
    await ui.press("Create Run", { saves: true });

    await ui.sees(
      `${fullMonthOf(later)} has not started yet. A run can cover the current month or an earlier one.`
    );
    const refused = await ui
      .recordId("revenue-recognition-run")
      .catch((error: Error) => error);
    expect(String(refused)).toContain("no revenue-recognition-run was made");
  });
});
