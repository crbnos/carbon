// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type RecordContext,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { employeeTypeValidator } from "~/modules/users/users.models";

const newType =
  form<TestFormInput<typeof employeeTypeValidator>>("employeeType");

/** A role: the levels its employees hold on each page. `presses` are the
 *  grid's controls, pressed in order as a person sets it up: a module's name
 *  opens its pages, "<Page>: <Level>" checks or unchecks that level, and a
 *  column's level sets every open page of its module. */
export const employeeType = defineRecord({
  name: "employeeType",

  async create({ app, ui }: RecordContext, presses: string[] = []) {
    await app.goto("/x/users/employee-types/new");
    for (const control of presses) await ui.press(control);
    const entered = await ui.save(newType, {
      name: unique(faker.person.jobTitle())
    });
    return { name: entered.name ?? "", entered };
  },

  actions: (type, { app, ui }) => ({
    /** Its form, opened from the list of employee types. */
    async open() {
      await app.goto("/x/users/employee-types");
      await ui.named(type.name).click();
      await ui.idle();
    },
    /** Presses these on its grid and saves it. */
    async change(presses: string[]) {
      await app.goto("/x/users/employee-types");
      await ui.named(type.name).click();
      // In the form: before its drawer opens, the sidebar's links read the
      // same as the modules (Inventory).
      const form = ui.form("employeeType");
      for (const control of presses) await form.press(control);
      await form.submit();
    },
    assert: {}
  })
});
