// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "@carbon/testing/helpers";

test.setup("sign in", { sessions: ["user"] }, async ({ app, ui, session }) => {
  await app.open("/login");
  await ui.fill({ email: process.env.CARBON_TEST_EMAIL ?? "" });
  await ui.submit();
  await session.save("user");
});
