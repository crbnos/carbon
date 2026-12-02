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
import { activateAccounting } from "./records/accounting/activation.ts";
import { onboard } from "./records/onboarding.ts";
import { requireSupplierApproval } from "./records/settings/approval-rule.ee.ts";

const signIn = form<TestFormInput<typeof magicLinkValidator>>("login");

// The email alone signs in: the app takes the local sign-in shortcut
// (DEV_BYPASS_EMAIL). The user has no company yet, so the app sends it
// through onboarding, and every test starts from the company it makes,
// with accounting on and supplier approval required, as a company sets them up.
// The session is the MES's too.
test.setup(
  "sign in and onboard",
  { sessions: ["user"] },
  async ({ app, browser, session, ui }) => {
    await app.open("/login");
    await ui.save(signIn, { email: process.env.CARBON_TEST_EMAIL ?? "" });
    const { company } = await onboard({ app, ui });
    await expect
      .poll(() => browser.evaluate(() => location.pathname), {
        message: "onboarding did not end in the app",
        timeout: 30_000
      })
      .toMatch(/^\/x(\/|$)/);
    await activateAccounting({ app, ui }, company.name ?? "");
    await requireSupplierApproval({ app, ui });
    await session.save("user");
  }
);
