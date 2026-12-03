// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { magicLinkValidator } from "@carbon/auth";
import {
  expect,
  faker,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import type { addressValidator } from "~/modules/settings/settings.models";
import type { onboardingUserValidator } from "~/modules/users/users.models";
import { newestMail } from "../mail.ts";
import { activateAccounting } from "./accounting/activation.ts";
import { storageUnit } from "./inventory/storage-unit.ts";
import { address, website } from "./made-up.ts";
import { requireSupplierApproval } from "./settings/approval-rule.ee.ts";
import { setGoodsInStorage } from "./settings/goods-in-storage.ts";

const signInForm = form<TestFormInput<typeof magicLinkValidator>>("login");

const user =
  form<TestFormInput<typeof onboardingUserValidator>>("onboarding.user");
const company =
  form<TestFormInput<typeof addressValidator>>("onboarding.company");

/** The steps a new user takes to their first company. It starts on the
 *  first step, where signing in sends a user with none; `chooseData` answers
 *  what the company starts with, no demo data unless told. */
export async function onboard(
  { ui }: RecordContext,
  chooseData = async () => {
    await ui.press("I don't need data");
    await ui.press("Next", { saves: true });
  }
) {
  await ui.press("Next", { saves: true });
  const person = await ui.save(user, {
    firstName: faker.person.firstName(),
    lastName: faker.person.lastName()
  });
  const entered = await ui.save(company, {
    name: faker.company.name(),
    ...address(),
    timezone: "America/Chicago",
    website: website(),
    baseCurrencyCode: "US Dollar"
  });
  await chooseData();
  return { user: person, company: entered };
}

/** Signs in an `email` whose account has a company, by the email alone: the
 *  local sign-in shortcut (DEV_BYPASS_EMAIL) another instance takes. */
export async function signIn(page: Page, { ui }: RecordContext, email: string) {
  await page.goto("/login");
  await ui.save(signInForm, { email });
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
    .toMatch(/^\/x(\/|$)/);
}

/** Signs `email` up as a person new to Carbon does: the code mailed to them
 *  signs them in, and the app sends them to onboarding. */
export async function signUp(page: Page, { ui }: RecordContext, email: string) {
  await page.goto("/login");
  await ui.save(signInForm, { email });
  const mail = await newestMail(email, /^Verify your email address$/);
  const [code] = mail.text.match(/\b\d{6}\b/) ?? [];
  if (!code) throw new Error("the verification mail holds no code");
  await expect(page).toHaveURL(/\/verify/);
  await page.keyboard.type(code);
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
    .toMatch(/^\/onboarding/);
}

/**
 * A new person's company, set up as a company sets itself up before the
 * tests start: accounting on, supplier approval required, and where received
 * goods wait for an inspection and where rejected ones go.
 */
export async function setUpCompany(page: Page, context: RecordContext) {
  const { company } = await onboard(context);
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: "onboarding did not end in the app",
      timeout: 30_000
    })
    .toMatch(/^\/x(\/|$)/);
  await activateAccounting(context, company.name ?? "");
  await requireSupplierApproval(context);
  const inspection = await storageUnit.create(context);
  const rejected = await storageUnit.create(context);
  await setGoodsInStorage(context, "Headquarters", {
    inspection: inspection.name,
    rejected: rejected.name
  });
}
