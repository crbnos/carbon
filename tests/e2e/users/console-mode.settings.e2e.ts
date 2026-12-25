// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";
import { mesPage } from "../context.ts";
import { test } from "../test.ts";

test.describe("users.console-mode", () => {
  // Console mode is the whole company's, so this runs alone
  // (`*.settings.e2e.ts`) and turns it off again. One test: turning console
  // mode on shows the person's PIN only the first time, and a worker's tests
  // share the person.
  test("a station in console mode opens the MES home on the operator picker, which still lists its people after a kiosk reset, leaves it with its own PIN, and opens the ERP again", async ({
    carbon,
    ui,
    page
  }) => {
    const pin = await carbon.settings.enableConsoleMode();
    try {
      await carbon.app.goto(mesPage("/x/operations"));
      await ui.named("Account:").click();
      await ui.press("Console Mode");
      await ui.press("Turn on console mode", { saves: true });

      // Where a company switch lands. Its index route refuses a station with
      // nobody pinned in before any loader runs (`redirectBeforeLoaders`);
      // the shell still loads, and shows the picker the steps below use.
      await carbon.app.goto(mesPage("/x"));
      const picker = ui.in("dialog", "Operator");
      await picker.sees("Station User");

      // A public kiosk clears the browser's storage when it resets. With
      // nobody pinned in the browser holds no token to read people again, so
      // the picker's list comes from the server.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Storage.clearDataForOrigin", {
        origin: new URL(mesPage("/")).origin,
        storageTypes: "indexeddb"
      });
      await page.reload();
      await picker.sees("Station User");

      // Only the station account leaves: the picker asks for its PIN.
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
