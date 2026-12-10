// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { test } from "../test.ts";

// Connecting needs Onshape's own consent screen, which no run reaches: what
// the sync and its webhook decide is proven in
// tests/integration/integrations/onshape-webhook.test.ts and
// onshape-revisions.test.ts.
test.describe("settings.onshape", () => {
  test("Onshape Government is set up with its own app, with released-asset sync offered", async ({
    page,
    baseURL,
    ui
  }) => {
    await createApp(page, baseURL ?? "").goto(
      "/x/settings/integrations/onshape-government"
    );

    await ui.sees("Client ID", "Sync released assets", "Install");
  });
});
