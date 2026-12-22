// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { itemPageGate } from "~/modules/items/items.models";
import { productionQuantityEditGate } from "~/modules/production/production.models";
import { missingTimeReminderGate } from "~/modules/projects/projects.models";
import { returnLineEscalateGate } from "~/modules/sales/sales.models";
import { employeeAccountCreateGate } from "~/modules/users/users.models";

// A button and its function read one of these, so a changed value changes who
// may do it in both places at once: the value is the decision, written here by hand.
// `employeeAccountCreateGate` is what a first-time add's RLS inserts need, and
// what an invite or re-add written outside RLS checks instead.
describe("the gates a button shares with its function", () => {
  it.each([
    [
      "editing production quantities",
      productionQuantityEditGate,
      { "production.jobs": "Edit" }
    ],
    [
      "escalating a return line to an Issue",
      returnLineEscalateGate,
      { "sales.returns": "Edit", "quality.issues": "Create" }
    ],
    [
      "creating a part",
      itemPageGate("Part", "Create"),
      { "parts.parts": "Create" }
    ],
    [
      "adding an employee outside RLS (an invite, a re-add)",
      employeeAccountCreateGate,
      { "users.accounts": "Edit", "people.employees": "Create" }
    ],
    [
      "sending missing time reminders",
      missingTimeReminderGate,
      { "projects.reports": "View", "people.employees": "Edit" }
    ]
  ])("%s needs exactly its pages", (_, gate, expected) => {
    expect(gate).toEqual(expected);
  });
});
