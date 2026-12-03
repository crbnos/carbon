// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  defineRecord,
  faker,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { createEmployeeValidator } from "~/modules/users/users.models";

type Input = TestFormInput<typeof createEmployeeValidator>;

const newEmployee = form<Input>("employee");

/** A person invited to the company. No mail leaves a run, so the invite
 *  waits: the person is an employee of the company, not yet signed in. */
export const employee = defineRecord({
  name: "employee",

  async create({ app, ui }: RecordContext, input: Input = {}) {
    await app.goto("/x/users/employees/new");
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    const entered = await ui.save(newEmployee, {
      // faker's own emails repeat across runs, and an address is invited once.
      email:
        `${firstName}.${crypto.randomUUID().slice(0, 8)}@example.com`.toLowerCase(),
      firstName,
      lastName,
      employeeType: any,
      ...input
    });
    return {
      id: await ui.recordId("person"),
      name: `${entered.firstName} ${entered.lastName}`,
      entered
    };
  },

  actions: () => ({ assert: {} })
});
