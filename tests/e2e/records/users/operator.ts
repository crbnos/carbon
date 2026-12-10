// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { createOperatorValidator } from "~/modules/users/users.models";
import type { Browser } from "../../context.ts";

const newOperator =
  form<TestFormInput<typeof createOperatorValidator>>("operator");

/** A console operator: a person with no sign-in, who pins in at a console. */
export type Operator = { name: string; pin: string };

/**
 * Adds an operator at Headquarters as an admin does in `at`, with console
 * mode on, and keeps the PIN the app shows once.
 */
export async function addOperator({ app, ui, page }: Browser) {
  await app.goto("/x/users/operators/new");
  const entered = await ui.save(newOperator, {
    firstName: faker.person.firstName(),
    // The console lists people by name: no other test's operator shares it.
    lastName: unique(faker.person.lastName()),
    locationId: "Headquarters"
  });
  const shown = page.getByRole("dialog", {
    name: "Console Operator Created"
  });
  await expect(shown).toBeVisible();
  const [pin] = (await shown.innerText()).match(/\b\d{4}\b/) ?? [];
  if (!pin) throw new Error("the new operator's PIN is not shown");
  await ui.press("Done");
  return { name: `${entered.firstName} ${entered.lastName}`, pin } as Operator;
}
