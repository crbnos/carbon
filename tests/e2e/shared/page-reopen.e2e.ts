// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// `app.goto` to the page already open passes through the app's home, so the
// page mounts again and loses what the last step left open. React Router
// draws each navigation as a React transition, and React drops one that a
// newer navigation overtakes before it is drawn: on a slow computer the home
// would never be drawn, and the page would keep its dialog. The browser's CPU
// runs 20 times slower here, so the home is never drawn in time.
test.describe("shared.page-reopen", () => {
  test("a page opened again over itself loses the dialog it had open, on a slow computer", async ({
    carbon,
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    const customer = await carbon.customer.create();
    const details = `/x/customer/${customer.id}/details`;
    await app.goto(details);
    await ui.press("More options");
    await ui.press("Delete Customer");
    await ui.in("dialog").sees(/^Are you sure you want to delete/);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
    await app.goto(details);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    await ui.lacks(/^Are you sure you want to delete/);
  });
});
