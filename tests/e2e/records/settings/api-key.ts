// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { apiKeyValidator } from "~/modules/settings/settings.models";

const newKey = form<TestFormInput<typeof apiKeyValidator>>("apiKey");

async function create(
  { app, ui }: RecordContext,
  presses: string[] = [],
  /** Runs once the grid is set, before the key is saved. */
  beforeSave?: () => Promise<void>
) {
  await app.goto("/x/settings/api-keys/new");
  // Named first, as a person does: leaving the empty name for the grid
  // shows its error and moves the grid under the pointer.
  const name = unique(faker.hacker.noun());
  await ui.type("Name", name);
  for (const control of presses) await ui.press(control);
  await beforeSave?.();
  const entered = await ui.save(newKey, { name });
  // The key is shown once, and this run has no use for it.
  await ui.sees("You can only see this key once. Store it safely.");
  await ui.press("Close");
  return { name: entered.name ?? "", entered };
}

/** A key another system calls the API with, holding the levels set on its
 *  grid by `presses`, as on an employee type's. */
export class ApiKey extends TestRecord<Made<typeof create>> {
  static readonly recordName = "apiKey";
  static readonly create = create;

  /** Its form, opened from the list of keys. */
  async open() {
    await this.app.goto("/x/settings/api-keys");
    await this.ui.named(this.made.name).click();
    await this.ui.idle();
  }
}
