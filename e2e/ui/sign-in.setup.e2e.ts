// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { magicLinkValidator } from "@carbon/auth";
import {
  expect,
  form,
  test,
  type TestFormInput
} from "@carbon/testing/helpers";

const signIn = form<TestFormInput<typeof magicLinkValidator>>("login.form");

// The email alone signs in: the app takes the local sign-in shortcut
// (DEV_BYPASS_EMAIL). The session is the MES's too.
test.setup(
  "sign in",
  { sessions: ["user"] },
  async ({ app, browser, session, ui }) => {
    await app.open("/login");
    await ui.save(signIn, { email: process.env.CARBON_TEST_EMAIL ?? "" });
    await expect
      .poll(() => browser.evaluate(() => location.pathname), {
        message: "the app did not sign the user in",
        timeout: 30_000
      })
      .toMatch(/^\/x(\/|$)/);
    await session.save("user");
  }
);
