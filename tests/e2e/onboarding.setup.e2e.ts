// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { magicLinkValidator } from "@carbon/auth";
import {
  createApp,
  expect,
  form,
  test,
  type TestFormInput
} from "@carbon/testing/helpers";
import { sessionFile } from "./context.ts";
import { activateAccounting } from "./records/accounting/activation.ts";
import { storageUnit } from "./records/inventory/storage-unit.ts";
import { onboard } from "./records/onboarding.ts";
import { requireSupplierApproval } from "./records/settings/approval-rule.ee.ts";
import { setGoodsInStorage } from "./records/settings/goods-in-storage.ts";

const signIn = form<TestFormInput<typeof magicLinkValidator>>("login");

// The email alone signs in: the app takes the local sign-in shortcut
// (DEV_BYPASS_EMAIL). The user has no company yet, so the app sends it
// through onboarding, and every test starts from the company it makes,
// with accounting on, supplier approval required and goods-in storage set,
// as a company sets them up.
// The session is the MES's too.
test("sign in and onboard", async ({ page, baseURL, ui }) => {
  const app = createApp(page, baseURL ?? "");
  await page.goto("/login");
  const email = process.env.CARBON_TEST_EMAIL;
  if (!email)
    throw new Error(
      "CARBON_TEST_EMAIL is not set, and .env.local gives no DEV_BYPASS_EMAIL"
    );
  await ui.save(signIn, { email });
  const { company } = await onboard({ app, ui });
  await expect
    .poll(() => page.evaluate(() => location.pathname), {
      message: "onboarding did not end in the app",
      timeout: 30_000
    })
    .toMatch(/^\/x(\/|$)/);
  await activateAccounting({ app, ui }, company.name ?? "");
  await requireSupplierApproval({ app, ui });
  // Where received goods wait for an inspection, and where rejected ones go.
  const inspection = await storageUnit.create({ app, ui });
  const rejected = await storageUnit.create({ app, ui });
  await setGoodsInStorage({ app, ui }, "Headquarters", {
    inspection: inspection.name,
    rejected: rejected.name
  });
  await page.context().storageState({ path: sessionFile });
});
