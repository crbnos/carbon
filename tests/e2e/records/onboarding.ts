// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { addressValidator } from "~/modules/settings/settings.models";
import type { onboardingUserValidator } from "~/modules/users/users.models";
import { address, website } from "./made-up.ts";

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
