// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { mesPage } from "../context.ts";
import { test } from "../test.ts";

test.describe("users.console-mode", () => {
  // Console mode is the whole company's, so this runs alone
  // (`*.settings.e2e.ts`) and turns it off again.
  test("a station in console mode leaves it from the operator picker with its own PIN, and opens the ERP again", async ({
    carbon,
    ui
  }) => {
    const pin = await carbon.settings.enableConsoleMode();
    try {
      await carbon.app.goto(mesPage("/x/operations"));
      await ui.named("Account:").click();
      await ui.press("Console Mode");
      await ui.press("Turn on console mode", { saves: true });

      // Only the station account leaves: the picker asks for its PIN.
      const picker = ui.in("dialog", "Operator");
      await picker.press("Exit console mode");
      await picker.type("PIN", pin);
      await ui.lacks("Exit console mode");

      // A console session is sent to the MES; this one opens the ERP page.
      await carbon.app.goto("/x/settings/people");
      await expect(ui.switch("Use console mode")).toBeChecked();
    } finally {
      await carbon.settings.disableConsoleMode();
    }
  });
});
