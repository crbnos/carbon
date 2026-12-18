// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { mesPage } from "../context.ts";
import { test } from "../test.ts";

test.describe("users.console-mode", () => {
  // Console mode is the whole company's, so this runs alone
  // (`*.settings.e2e.ts`) and turns it off again.
  test("a station in console mode leaves it from the operator picker in one tap, without a PIN, and opens the ERP again", async ({
    carbon,
    ui
  }) => {
    await carbon.settings.enableConsoleMode();
    try {
      await carbon.app.goto(mesPage("/x/operations"));
      await ui.named("Account:").click();
      await ui.press("Console Mode", { saves: true });

      // One tap: the account menu closed as console mode came on, so it does
      // not swallow the picker's first tap.
      await ui
        .in("dialog", "Operator")
        .press("Exit console mode", { saves: true });
      await ui.lacks("Exit console mode");

      // A console session is sent to the MES; this one opens the ERP page.
      await carbon.app.goto("/x/settings/people");
      await expect(ui.switch("Use console mode")).toBeChecked();
    } finally {
      await carbon.settings.disableConsoleMode();
    }
  });
});
