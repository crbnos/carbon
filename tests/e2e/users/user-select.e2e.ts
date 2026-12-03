// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { test } from "../test.ts";

/** The signed-in person's name, as their profile gives it. */
async function myName(page: Page, baseURL: string) {
  await createApp(page, baseURL).goto("/x?account=profile");
  const name = await Promise.all(
    ["First Name", "Last Name"].map((label) =>
      page.getByRole("textbox", { name: label }).inputValue()
    )
  );
  await page.keyboard.press("Escape");
  return { name: name.join(" "), lastName: name[1] ?? "" };
}

test.describe("users.user-select", () => {
  // The people picker lists groups as a tree and finds people by search; a
  // saved choice is shown again, by name, when its form reopens.
  test("a group keeps the groups and people picked for it, and loses the one taken off", async ({
    carbon,
    page,
    baseURL
  }) => {
    const me = await myName(page, baseURL ?? "");
    const crew = await carbon.group.create({ groups: ["All Employees"] });
    await crew.assert.hasMembers(["All Employees"]);

    // A group made a moment ago is in the list the next picker opens with.
    const leads = await carbon.group.create({
      groups: [crew.name],
      people: [{ name: me.name, search: me.lastName }]
    });
    await leads.assert.hasMembers([crew.name, me.name]);

    await leads.remove(crew.name);
    await leads.assert.hasMembers([me.name]);
  });
});
